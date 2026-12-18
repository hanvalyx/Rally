/**
 * Game audio (enhancement 4): music + sound effects on the host / projector screens.
 *
 *  - Sequencer: pattern notation, scheduling math (pure), the look-ahead scheduler (fake clock).
 *  - Tracks / instruments / effects: every definition is well-formed in both themes and renders into
 *    a fake AudioContext without errors (no real Web Audio in node).
 *  - Engine (fake AudioContext): lazy context + autoplay-suspended state, crossfades never reach full
 *    volume on both tracks at once, pause / resume, cancel, manifest file overrides with synth fallback.
 *  - Director (fake engine): phase → track mapping, no restart on re-render, restart per question,
 *    countdown beats on the server clock, time's-up / reveal, pause / resume, cancel, activation.
 *  - Settings persistence ('rally:sound'), the BroadcastChannel claim (fake channel), and the React hook
 *    and controls (fake DOM + server rendering) in both themes.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { createMemoryRouter, RouterProvider } from 'react-router';
import type { HostView, StageView } from '../../shared/types.ts';
import type { ThemeName } from '../../shared/theme.ts';
import { DEFAULT_CAST } from '../../shared/cast.ts';
import {
  dueSteps,
  eventsAt,
  melody,
  midiToFreq,
  noteToMidi,
  resyncIfLate,
  rhythm,
  Sequencer,
  stepDurationSec,
  stepTime,
  swingOffsetSec,
  trackLengthSteps,
  trackPosition,
  type StepClock,
  type TrackDefinition,
} from '../../client/src/audio/sequencer.ts';
import { INSTRUMENT_IDS, INSTRUMENTS, createNoiseBuffer, type VoiceTarget } from '../../client/src/audio/synth.ts';
import { SYNTH_SFX } from '../../client/src/audio/sfx.ts';
import { SYNTH_TRACKS, synthTrack } from '../../client/src/audio/tracks/index.ts';
import {
  AUDIO_MANIFEST,
  defaultLoop,
  isUsableAudioUrl,
  manifestUrls,
  MUSIC_TRACK_IDS,
  resolveAudioFile,
  SFX_IDS,
  type AudioManifest,
  type MusicTrackId,
} from '../../client/src/audio/manifest.ts';
import {
  AudioEngine,
  crossfadeGains,
  MIX,
  planCrossfade,
  volumeToGain,
  type AudioEngineLike,
  type EngineTimers,
  type PlayMusicOptions,
  type PlaySfxOptions,
} from '../../client/src/audio/engine.ts';
import { AudioDirector, countdownBeats, FADES, musicForPhase, STING_AFTER_LOCK_MS, TENSION_LEAD_MS, type DirectorView } from '../../client/src/audio/director.ts';
import {
  clampVolume,
  DEFAULT_SOUND_SETTINGS,
  DISPLAY_SOUND_KEY,
  getSoundSettingsSnapshot,
  loadDisplaySoundOn,
  loadSoundSettings,
  normalizeSoundSettings,
  resetSoundSettingsCache,
  saveDisplaySoundOn,
  saveSoundSettings,
  SOUND_STORAGE_KEY,
  subscribeSoundSettings,
} from '../../client/src/audio/settings.ts';
import { AUDIO_CHANNEL_NAME, isNewerClaim, PROBE_MS, SoundClaim, type ChannelLike, type ClaimState } from '../../client/src/audio/claim.ts';
import { computeActive, computeNeedsUnlock, useGameAudio, type GameAudioControls } from '../../client/src/audio/useGameAudio.ts';
import { SoundControls, SOUND_DEVICE_HINT, UNLOCK_LABEL, YIELDED_LABEL } from '../../client/src/audio/SoundControls.tsx';
import { HostControlBar, hostPrimaryAction } from '../../client/src/pages/game/components/HostControlBar.tsx';
import { resetTestTheme, setTestTheme } from './themeTestUtils.ts';
import { installFakeDom } from './fakeDom.ts';

const dom = installFakeDom();
const { createRoot } = await import('react-dom/client');

// ===========================================================================
// Fakes
// ===========================================================================

type ParamEvent = { kind: 'set' | 'linear' | 'exp' | 'target'; time: number; value: number; tc: number };

/** AudioParam with automation evaluation (set / linear / exponential), validating like browsers do. */
class FakeParam {
  readonly ctx: FakeAudioContext;
  base: number;
  events: ParamEvent[] = [];
  constructor(ctx: FakeAudioContext, value: number) {
    this.ctx = ctx;
    this.base = value;
  }
  get value(): number {
    return this.valueAt(this.ctx.currentTime);
  }
  set value(v: number) {
    if (!Number.isFinite(v)) throw new TypeError('non-finite value');
    this.base = v;
  }
  private insert(e: ParamEvent): this {
    if (!Number.isFinite(e.time) || !Number.isFinite(e.value)) throw new TypeError(`non-finite automation ${e.kind} ${e.value}@${e.time}`);
    if (e.time < 0) throw new RangeError('negative time');
    let i = this.events.length;
    while (i > 0 && this.events[i - 1].time > e.time) i--;
    this.events.splice(i, 0, e);
    return this;
  }
  setValueAtTime(value: number, time: number) {
    return this.insert({ kind: 'set', time, value, tc: 0 });
  }
  linearRampToValueAtTime(value: number, time: number) {
    return this.insert({ kind: 'linear', time, value, tc: 0 });
  }
  exponentialRampToValueAtTime(value: number, time: number) {
    if (!(value > 0) && !(value < 0)) throw new RangeError('exponential ramp to 0');
    return this.insert({ kind: 'exp', time, value, tc: 0 });
  }
  setTargetAtTime(value: number, time: number, tc: number) {
    return this.insert({ kind: 'target', time, value, tc });
  }
  cancelScheduledValues(time: number) {
    this.events = this.events.filter((e) => e.time < time);
    return this;
  }
  valueAt(t: number): number {
    let prevT = 0;
    let prevV = this.base;
    for (const e of this.events) {
      if (e.kind === 'set' || e.kind === 'target') {
        if (e.time > t) break;
        prevV = e.kind === 'set' ? e.value : e.value + (prevV - e.value) * Math.exp(-(t - e.time) / e.tc);
        prevT = e.time;
        continue;
      }
      if (e.time <= t) {
        prevT = e.time;
        prevV = e.value;
        continue;
      }
      const span = e.time - prevT;
      const f = span <= 0 ? 1 : Math.max(0, (t - prevT) / span);
      if (e.kind === 'exp' && prevV > 0 && e.value > 0) return prevV * Math.pow(e.value / prevV, f);
      return prevV + (e.value - prevV) * f;
    }
    return prevV;
  }
  /** Every value the automation ever targets. */
  allValues(): number[] {
    return [this.base, ...this.events.map((e) => e.value)];
  }
}

class FakeNode {
  readonly ctx: FakeAudioContext;
  connections: FakeNode[] = [];
  disconnected = false;
  constructor(ctx: FakeAudioContext) {
    this.ctx = ctx;
  }
  connect(dest: FakeNode) {
    this.connections.push(dest);
    return dest;
  }
  disconnect() {
    this.connections = [];
    this.disconnected = true;
  }
}

class FakeGain extends FakeNode {
  gain: FakeParam;
  constructor(ctx: FakeAudioContext) {
    super(ctx);
    this.gain = new FakeParam(ctx, 1);
  }
}

class FakeSource extends FakeNode {
  startTime: number | null = null;
  stopTime: number | null = null;
  offset = 0;
  start(when = 0, offset = 0) {
    if (this.startTime !== null) throw new Error('InvalidStateError: start called twice');
    if (!Number.isFinite(when) || when < 0) throw new RangeError('bad start time');
    this.startTime = when;
    this.offset = offset;
  }
  stop(when = 0) {
    if (this.startTime === null) throw new Error('InvalidStateError: stop before start');
    this.stopTime = when;
  }
}

class FakeOscillator extends FakeSource {
  type: OscillatorType = 'sine';
  frequency: FakeParam;
  detune: FakeParam;
  constructor(ctx: FakeAudioContext) {
    super(ctx);
    this.frequency = new FakeParam(ctx, 440);
    this.detune = new FakeParam(ctx, 0);
  }
}

class FakeBuffer {
  readonly numberOfChannels: number;
  readonly length: number;
  readonly sampleRate: number;
  tag = '';
  private data: Float32Array[];
  constructor(channels: number, length: number, sampleRate: number) {
    this.numberOfChannels = channels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.data = Array.from({ length: channels }, () => new Float32Array(length));
  }
  get duration() {
    return this.length / this.sampleRate;
  }
  getChannelData(c: number) {
    return this.data[c];
  }
}

class FakeBufferSource extends FakeSource {
  buffer: FakeBuffer | null = null;
  loop = false;
}

class FakeBiquad extends FakeNode {
  type: BiquadFilterType = 'lowpass';
  frequency: FakeParam;
  Q: FakeParam;
  constructor(ctx: FakeAudioContext) {
    super(ctx);
    this.frequency = new FakeParam(ctx, 350);
    this.Q = new FakeParam(ctx, 1);
  }
}

class FakeCompressor extends FakeNode {
  threshold: FakeParam;
  knee: FakeParam;
  ratio: FakeParam;
  attack: FakeParam;
  release: FakeParam;
  constructor(ctx: FakeAudioContext) {
    super(ctx);
    this.threshold = new FakeParam(ctx, -24);
    this.knee = new FakeParam(ctx, 30);
    this.ratio = new FakeParam(ctx, 12);
    this.attack = new FakeParam(ctx, 0.003);
    this.release = new FakeParam(ctx, 0.25);
  }
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  /** Lets tests emulate a browser that blocks audio (resume() leaves it suspended). */
  static allowResume = true;
  currentTime = 0;
  sampleRate = 8000;
  state: 'suspended' | 'running' | 'closed' = 'suspended';
  allowResume = FakeAudioContext.allowResume;
  destination: FakeNode;
  onstatechange: (() => void) | null = null;
  oscillators: FakeOscillator[] = [];
  bufferSources: FakeBufferSource[] = [];
  gains: FakeGain[] = [];
  compressors: FakeCompressor[] = [];
  decodeFails = false;
  resumeCalls = 0;
  constructor() {
    this.destination = new FakeNode(this);
    FakeAudioContext.instances.push(this);
  }
  private setState(s: FakeAudioContext['state']) {
    if (s === this.state) return;
    this.state = s;
    this.onstatechange?.();
  }
  resume() {
    this.resumeCalls++;
    if (this.allowResume && this.state !== 'closed') this.setState('running');
    return Promise.resolve();
  }
  suspend() {
    if (this.state !== 'closed') this.setState('suspended');
    return Promise.resolve();
  }
  close() {
    this.setState('closed');
    return Promise.resolve();
  }
  createGain() {
    const g = new FakeGain(this);
    this.gains.push(g);
    return g;
  }
  createOscillator() {
    const o = new FakeOscillator(this);
    this.oscillators.push(o);
    return o;
  }
  createBufferSource() {
    const s = new FakeBufferSource(this);
    this.bufferSources.push(s);
    return s;
  }
  createBiquadFilter() {
    return new FakeBiquad(this);
  }
  createDynamicsCompressor() {
    const c = new FakeCompressor(this);
    this.compressors.push(c);
    return c;
  }
  createBuffer(channels: number, length: number, sampleRate: number) {
    return new FakeBuffer(channels, length, sampleRate);
  }
  decodeAudioData(data: ArrayBuffer) {
    if (this.decodeFails) return Promise.reject(new Error('EncodingError'));
    const b = new FakeBuffer(2, this.sampleRate * 4, this.sampleRate);
    b.tag = new TextDecoder().decode(data);
    return Promise.resolve(b);
  }
}

const asCtx = (c: FakeAudioContext) => c as unknown as AudioContext;

/** Manual timers + audio clock, advanced together in 5 ms steps. */
class FakeTimers implements EngineTimers {
  now = 0;
  private nextId = 1;
  private intervals = new Map<number, { fn: () => void; ms: number; next: number }>();
  private timeouts = new Map<number, { fn: () => void; due: number }>();
  ctx: FakeAudioContext | null = null;
  setInterval(fn: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.intervals.set(id, { fn, ms: Math.max(1, ms), next: this.now + Math.max(1, ms) });
    return id;
  }
  clearInterval(handle: unknown): void {
    this.intervals.delete(handle as number);
  }
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.timeouts.set(id, { fn, due: this.now + Math.max(0, ms) });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.timeouts.delete(handle as number);
  }
  get activeIntervals(): number {
    return this.intervals.size;
  }
  advance(ms: number): void {
    const end = this.now + ms;
    while (this.now < end) {
      this.now = Math.min(end, this.now + 5);
      if (this.ctx && this.ctx.state === 'running') this.ctx.currentTime = this.now / 1000;
      for (const [id, t] of [...this.timeouts]) {
        if (t.due <= this.now) {
          this.timeouts.delete(id);
          t.fn();
        }
      }
      for (const [id, iv] of [...this.intervals]) {
        if (!this.intervals.has(id)) continue;
        while (iv.next <= this.now && this.intervals.has(id)) {
          iv.next += iv.ms;
          iv.fn();
        }
      }
    }
  }
}

function makeEngine(options: { manifest?: AudioManifest; fetch?: (url: string) => Promise<ArrayBuffer>; allowResume?: boolean } = {}) {
  const timers = new FakeTimers();
  let ctx: FakeAudioContext | null = null;
  const createContext = vi.fn(() => {
    ctx = new FakeAudioContext();
    ctx.allowResume = options.allowResume ?? true;
    timers.ctx = ctx;
    return asCtx(ctx);
  });
  const engine = new AudioEngine({
    manifest: options.manifest ?? { files: {}, christmas: {} },
    createContext,
    timers,
    fetchArrayBuffer: options.fetch ?? (() => Promise.reject(new Error('no files in this test'))),
  });
  return {
    engine,
    timers,
    createContext,
    get ctx(): FakeAudioContext {
      if (!ctx) throw new Error('no AudioContext yet');
      return ctx;
    },
  };
}

const fade = (g: GainNode) => g as unknown as FakeGain;
const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

// ===========================================================================
// Sequencer: notation + scheduling math
// ===========================================================================

describe('sequencer notation', () => {
  it('note names map to MIDI numbers and frequencies', () => {
    expect(noteToMidi('C4')).toBe(60);
    expect(noteToMidi('A4')).toBe(69);
    expect(noteToMidi('F#3')).toBe(54);
    expect(noteToMidi('Bb2')).toBe(46);
    expect(noteToMidi('c-1')).toBe(0);
    expect(() => noteToMidi('H2')).toThrow(/Bad note/);
    expect(midiToFreq(69)).toBeCloseTo(440, 9);
    expect(midiToFreq(81)).toBeCloseTo(880, 9);
    expect(midiToFreq(57)).toBeCloseTo(220, 9);
  });

  it('rhythm(): accents, soft hits, rolls and rests; spaces and bar lines are ignored', () => {
    const p = rhythm('X.x. | o.r.');
    expect(p).toHaveLength(8);
    expect(p.map((h) => (h ? h.vel : 0))).toEqual([1, 0, 0.75, 0, 0.45, 0, 0.6, 0]);
    expect(p[6]?.roll).toBe(true);
    expect(rhythm('x', 'A6')[0]?.notes).toEqual([93]);
    expect(() => rhythm('x?x')).toThrow(/Bad rhythm/);
  });

  it('melody(): notes, held notes, rests, chords and accents', () => {
    const p = melody('C4 - E4 . G4+B4! . D4? -');
    expect(p).toHaveLength(8);
    expect(p[0]).toEqual({ vel: 0.8, notes: [60], len: 2 });
    expect(p[1]).toBeNull();
    expect(p[2]).toEqual({ vel: 0.8, notes: [64], len: 1 });
    expect(p[4]).toEqual({ vel: 1, notes: [67, 71], len: 1 });
    expect(p[6]).toEqual({ vel: 0.5, notes: [62], len: 2 });
  });
});

describe('sequencer scheduling math', () => {
  const clock = (over: Partial<StepClock> = {}): StepClock => ({ anchorTime: 10, anchorStep: 0, stepDur: 0.125, swing: 0, ...over });

  it('step length from tempo; swing delays odd steps only', () => {
    expect(stepDurationSec(120)).toBeCloseTo(0.125, 12);
    expect(stepDurationSec(120, 2)).toBeCloseTo(0.25, 12);
    expect(stepDurationSec(96)).toBeCloseTo(0.15625, 12);
    expect(swingOffsetSec(2, 0.125, 0.2)).toBe(0);
    expect(swingOffsetSec(3, 0.125, 0.2)).toBeCloseTo(0.025, 12);
  });

  it('stepTime is anchored on the audio clock', () => {
    expect(stepTime(clock(), 0)).toBe(10);
    expect(stepTime(clock(), 8)).toBeCloseTo(11, 12);
    expect(stepTime(clock({ anchorStep: 16, anchorTime: 20 }), 20)).toBeCloseTo(20.5, 12);
    expect(stepTime(clock({ swing: 0.2 }), 1)).toBeCloseTo(10.15, 12);
  });

  it('dueSteps returns exactly the steps starting inside the look-ahead window', () => {
    expect(dueSteps(clock(), 0, 10.3)).toEqual([0, 1, 2]);
    expect(dueSteps(clock(), 3, 10.3)).toEqual([]);
    expect(dueSteps(clock(), 0, 9.99)).toEqual([]);
    expect(dueSteps(clock(), 0, 100, 4)).toEqual([0, 1, 2, 3]);
  });

  it('a stalled timer re-anchors instead of bursting every missed step', () => {
    const c = clock();
    expect(resyncIfLate(c, 4, 10.5)).toBe(c); // step 4 is due exactly now
    const late = resyncIfLate(c, 4, 12);
    expect(late.anchorStep).toBe(4);
    expect(stepTime(late, 4)).toBeCloseTo(12.02, 12);
    expect(dueSteps(late, 4, 12 + 0.1)).toEqual([4]); // one step, not the 12 that were missed
  });

  const def: TrackDefinition = {
    id: 't',
    bpm: 120,
    intro: { steps: 4, voices: [] },
    loop: { steps: 8, voices: [] },
    loops: 2,
    tail: { steps: 2, voices: [] },
    tension: { steps: 4, voices: [] },
  };

  it('trackPosition walks intro → loop × n → tail → end; tension swaps the loop section', () => {
    expect(trackPosition(def, 0)).toMatchObject({ part: 'intro', local: 0 });
    expect(trackPosition(def, 3)).toMatchObject({ part: 'intro', local: 3 });
    expect(trackPosition(def, 4)).toMatchObject({ part: 'loop', local: 0, loopIndex: 0 });
    expect(trackPosition(def, 13)).toMatchObject({ part: 'loop', local: 1, loopIndex: 1 });
    expect(trackPosition(def, 20)).toMatchObject({ part: 'tail', local: 0 });
    expect(trackPosition(def, 21)).toMatchObject({ part: 'tail', local: 1 });
    expect(trackPosition(def, 22)).toBeNull();
    expect(trackPosition(def, 9, true)?.section).toBe(def.tension);
    expect(trackPosition(def, 9, true)?.local).toBe(1); // (5 % 8) % 4
    expect(trackPosition(def, 2, true)?.section).toBe(def.intro); // no tension during the intro
    expect(trackLengthSteps(def)).toBe(22);
    const endless: TrackDefinition = { id: 'e', bpm: 100, loop: { steps: 16, voices: [] } };
    expect(trackPosition(endless, 1_000_000)).toMatchObject({ part: 'loop', local: 0, loopIndex: 62_500 });
    expect(trackLengthSteps(endless)).toBe(Infinity);
  });

  it('eventsAt repeats shorter patterns across the section', () => {
    const section = { steps: 8, voices: [{ inst: 'kick' as const, pattern: rhythm('X...') }, { inst: 'hat' as const, pattern: rhythm('..x...x.') }] };
    expect(eventsAt(section, 0).map((e) => e.voice.inst)).toEqual(['kick']);
    expect(eventsAt(section, 4).map((e) => e.voice.inst)).toEqual(['kick']);
    expect(eventsAt(section, 6).map((e) => e.voice.inst)).toEqual(['hat']);
    expect(eventsAt(section, 1)).toEqual([]);
  });
});

describe('Sequencer (look-ahead scheduler)', () => {
  function run(def: TrackDefinition) {
    const timers = new FakeTimers();
    let now = 0;
    const played: Array<{ inst: string; time: number }> = [];
    const ends: number[] = [];
    const s = new Sequencer({
      def,
      now: () => now,
      startTime: 0.05,
      timers,
      play: (voice, _hit, time) => played.push({ inst: voice.inst, time }),
      onEnd: (t) => ends.push(t),
    });
    const advance = (ms: number) => {
      const end = timers.now + ms;
      while (timers.now < end) {
        timers.advance(5);
        now = timers.now / 1000;
      }
    };
    return { s, timers, played, ends, advance, setNow: (t: number) => (now = t) };
  }

  const four: TrackDefinition = { id: 'q', bpm: 120, loop: { steps: 4, voices: [{ inst: 'kick', pattern: rhythm('xxxx') }] } };

  it('schedules every step once, ahead of time, on the audio clock', () => {
    const r = run(four);
    r.s.start();
    r.advance(1000);
    const times = r.played.map((p) => p.time);
    expect(new Set(times).size).toBe(times.length); // no duplicates
    times.forEach((t, i) => expect(t).toBeCloseTo(0.05 + i * 0.125, 9));
    expect(Math.max(...times)).toBeLessThanOrEqual(1 + 0.15 + 1e-9); // never further ahead than the look-ahead
    expect(times.length).toBeGreaterThanOrEqual(8);
  });

  it('tension switches the section from the given audio time on', () => {
    const def: TrackDefinition = {
      id: 'q',
      bpm: 120,
      loop: { steps: 4, voices: [{ inst: 'tick', pattern: rhythm('x.x.') }] },
      tension: { steps: 4, voices: [{ inst: 'tick', pattern: rhythm('xxxx') }] },
    };
    const r = run(def);
    r.s.setTension(1.05);
    r.s.start();
    r.advance(2000);
    const before = r.played.filter((p) => p.time < 1.05).length;
    const after = r.played.filter((p) => p.time >= 1.05 && p.time < 2.05).length;
    expect(before).toBe(4); // eighths: 0.05, 0.3, 0.55, 0.8
    expect(after).toBe(8); // sixteenths
  });

  it('pause stops scheduling; resume continues from the same step, re-anchored', () => {
    const r = run(four);
    r.s.start();
    r.advance(500);
    r.s.pause();
    const n = r.played.length;
    const next = r.s.nextStep;
    r.advance(3000);
    expect(r.played.length).toBe(n);
    expect(r.timers.activeIntervals).toBe(0);
    r.s.resume(r.timers.now / 1000 + 0.05);
    r.advance(10);
    expect(r.played.length).toBeGreaterThan(n);
    expect(r.played[n].time).toBeCloseTo(3.55, 9);
    expect(r.s.nextStep).toBeGreaterThan(next);
  });

  it('stopAt keeps playing through a fade-out, then stops', () => {
    const r = run(four);
    r.s.start();
    r.advance(200);
    r.s.stopAt(0.8);
    r.advance(2000);
    expect(Math.max(...r.played.map((p) => p.time))).toBeLessThan(0.8);
    expect(r.played.some((p) => p.time > 0.6)).toBe(true);
    expect(r.s.isEnded).toBe(true);
    expect(r.timers.activeIntervals).toBe(0);
  });

  it('a finite track ends by itself (onEnd once, timer released)', () => {
    const def: TrackDefinition = { id: 'f', bpm: 120, loop: { steps: 4, voices: [{ inst: 'kick', pattern: rhythm('x') }] }, loops: 2 };
    const r = run(def);
    r.s.start();
    r.advance(3000);
    expect(r.played).toHaveLength(8);
    expect(r.ends).toHaveLength(1);
    expect(r.ends[0]).toBeCloseTo(0.05 + 8 * 0.125, 9);
    expect(r.timers.activeIntervals).toBe(0);
  });

  it('after a stall it skips ahead instead of firing the backlog', () => {
    const r = run(four);
    r.s.start();
    r.advance(100);
    const n = r.played.length;
    r.setNow(5); // the tab was frozen for ~5 s
    r.s.tick();
    const burst = r.played.slice(n);
    expect(burst.length).toBeLessThanOrEqual(2);
    for (const p of burst) expect(p.time).toBeGreaterThanOrEqual(5);
  });
});

// ===========================================================================
// Tracks, instruments, effects
// ===========================================================================

function voiceTarget(ctx: FakeAudioContext): VoiceTarget {
  return { ctx: asCtx(ctx), out: asCtx(ctx).destination, noise: createNoiseBuffer(asCtx(ctx)) };
}

describe('synth tracks', () => {
  const themes: ThemeName[] = ['classic', 'christmas'];

  it('every music cue has a synth track in both themes, well-formed and in tune', () => {
    for (const id of MUSIC_TRACK_IDS) {
      for (const theme of themes) {
        const def = SYNTH_TRACKS[id](theme);
        expect(def.id).toBe(id);
        expect(def.bpm).toBeGreaterThanOrEqual(80);
        expect(def.bpm).toBeLessThanOrEqual(140);
        for (const section of [def.intro, def.loop, def.tension, def.tail]) {
          if (!section) continue;
          expect(section.steps % 16).toBe(0); // whole bars
          for (const voice of section.voices) {
            expect(INSTRUMENT_IDS).toContain(voice.inst);
            expect(voice.pattern.length).toBeGreaterThan(0);
            expect(section.steps % voice.pattern.length).toBe(0); // patterns line up with the section
            for (const hit of voice.pattern) {
              if (!hit) continue;
              expect(hit.vel).toBeGreaterThan(0);
              expect(hit.vel * (voice.gain ?? 1)).toBeLessThanOrEqual(1);
              expect(hit.len).toBeGreaterThanOrEqual(1);
              for (const n of hit.notes) {
                expect(n).toBeGreaterThanOrEqual(23);
                expect(n).toBeLessThanOrEqual(100);
              }
            }
          }
        }
      }
    }
  });

  it('track shapes: lobby / question / leaderboard loop; question has tension; podium is a ~30 s fanfare that ends', () => {
    const q = synthTrack('question', 'classic');
    expect(q.tension).toBeTruthy();
    expect(q.tension?.steps).toBe(q.loop.steps);
    expect(trackLengthSteps(synthTrack('lobby', 'classic'))).toBe(Infinity);
    expect(trackLengthSteps(q)).toBe(Infinity);
    const lb = synthTrack('leaderboard', 'classic');
    expect(lb.intro).toBeTruthy(); // drum-roll build first
    expect(lb.intro?.voices.some((v) => v.inst === 'snare' && v.pattern.every((h) => h?.roll))).toBe(true);
    expect(trackLengthSteps(lb)).toBe(Infinity);
    const podium = synthTrack('podium', 'classic');
    expect(podium.intro?.voices.some((v) => v.inst === 'brass')).toBe(true);
    const seconds = trackLengthSteps(podium) * stepDurationSec(podium.bpm, podium.stepsPerBeat ?? 4);
    expect(seconds).toBeGreaterThan(20);
    expect(seconds).toBeLessThan(45);
    expect(synthTrack('podium', 'classic')).toBe(podium); // cached
  });

  it('Christmas variants keep the structure, with sleigh bells and bell timbres; Classic has neither', () => {
    for (const id of MUSIC_TRACK_IDS) {
      const classic = synthTrack(id, 'classic');
      const xmas = synthTrack(id, 'christmas');
      expect(xmas.bpm).toBe(classic.bpm);
      expect(xmas.loop.steps).toBe(classic.loop.steps);
      expect(xmas.intro?.steps).toBe(classic.intro?.steps);
      expect(trackLengthSteps(xmas)).toBe(trackLengthSteps(classic));
      const insts = (d: TrackDefinition) => new Set([d.intro, d.loop, d.tension, d.tail].flatMap((s) => s?.voices.map((v) => v.inst) ?? []));
      expect(insts(xmas).has('sleigh')).toBe(true);
      expect(insts(xmas).has('bell') || insts(xmas).has('celesta')).toBe(true);
      expect(insts(classic).has('sleigh')).toBe(false);
    }
  });

  it('every instrument schedules valid, decaying automation and stops its sources', () => {
    const ctx = new FakeAudioContext();
    const v = voiceTarget(ctx);
    for (const id of INSTRUMENT_IDS) {
      const before = ctx.gains.length;
      const sources = INSTRUMENTS[id](v, 1, { note: 60, vel: 1, dur: 0.5 });
      expect(sources.length, id).toBeGreaterThan(0);
      for (const s of sources as unknown as FakeSource[]) {
        expect(s.startTime, id).not.toBeNull();
        expect(s.stopTime, id).not.toBeNull();
        expect(s.stopTime as number).toBeGreaterThan(s.startTime as number);
        expect(s.stopTime as number).toBeLessThan(1 + 5);
      }
      for (const g of ctx.gains.slice(before)) {
        for (const value of g.gain.allValues()) expect(value, id).toBeLessThanOrEqual(1);
        expect(g.gain.valueAt(10), id).toBe(0); // silent once the note is over
      }
    }
  });

  it('every effect renders in both themes (the last countdown beat is pitched up)', () => {
    for (const theme of themes) {
      for (const id of SFX_IDS) {
        const ctx = new FakeAudioContext();
        const r = SYNTH_SFX[id](voiceTarget(ctx), 2, { theme, step: 2 });
        expect(r.sources.length, `${theme} ${id}`).toBeGreaterThan(0);
        expect(r.duration).toBeGreaterThan(0.2);
        expect(r.duration).toBeLessThan(3);
      }
    }
    const pitch = (step: number) => {
      const ctx = new FakeAudioContext();
      SYNTH_SFX.countdownTick(voiceTarget(ctx), 0, { theme: 'classic', step });
      return Math.max(...ctx.oscillators.map((o) => o.frequency.allValues()[1]));
    };
    expect(pitch(1)).toBeGreaterThan(pitch(3));
  });

  it('a few minutes of every track render without errors and with bounded node counts', () => {
    for (const theme of themes) {
      for (const id of MUSIC_TRACK_IDS) {
        const e = makeEngine();
        e.engine.unlock();
        e.engine.playMusic(id, { theme });
        e.timers.advance(40_000);
        expect(e.ctx.oscillators.length, `${theme} ${id}`).toBeGreaterThan(50);
        expect(e.ctx.oscillators.length, `${theme} ${id}`).toBeLessThan(40 * 900);
        e.engine.dispose();
      }
    }
  });
});

// ===========================================================================
// Manifest
// ===========================================================================

describe('manifest (swap in audio files without code changes)', () => {
  const manifest: AudioManifest = {
    files: { lobby: '/audio/lobby.mp3', podium: { url: '/audio/podium.mp3' }, reveal: { url: '/audio/reveal.mp3', loop: true, gain: 3 }, question: 'https://cdn.example.com/q.mp3' },
    christmas: { lobby: { url: '/audio/lobby-xmas.mp3', gain: 0.5 } },
  };

  it('ships with no files: every cue uses the original synth sound and nothing is downloaded', () => {
    for (const cue of [...MUSIC_TRACK_IDS, ...SFX_IDS]) {
      expect(resolveAudioFile(cue, 'classic')).toBeNull();
      expect(resolveAudioFile(cue, 'christmas')).toBeNull();
    }
    expect(manifestUrls(AUDIO_MANIFEST)).toEqual([]);
  });

  it('theme-specific entries win, then shared ones; options are normalised', () => {
    expect(resolveAudioFile('lobby', 'classic', manifest)).toEqual({ url: '/audio/lobby.mp3', loop: true, gain: 1 });
    expect(resolveAudioFile('lobby', 'christmas', manifest)).toEqual({ url: '/audio/lobby-xmas.mp3', loop: true, gain: 0.5 });
    expect(resolveAudioFile('podium', 'christmas', manifest)).toEqual({ url: '/audio/podium.mp3', loop: false, gain: 1 });
    // Effects never loop; gain is clamped.
    expect(resolveAudioFile('reveal', 'classic', manifest)).toEqual({ url: '/audio/reveal.mp3', loop: false, gain: 1 });
    // Other hosts are blocked by the CSP: ignored, so the synth plays.
    expect(resolveAudioFile('question', 'classic', manifest)).toBeNull();
    expect(resolveAudioFile('leaderboard', 'classic', manifest)).toBeNull();
    expect(manifestUrls(manifest).sort()).toEqual(['/audio/lobby-xmas.mp3', '/audio/lobby.mp3', '/audio/podium.mp3', '/audio/reveal.mp3']);
  });

  it('default looping and URL rules', () => {
    expect(defaultLoop('lobby')).toBe(true);
    expect(defaultLoop('question')).toBe(true);
    expect(defaultLoop('leaderboard')).toBe(true);
    expect(defaultLoop('podium')).toBe(false);
    expect(defaultLoop('timeUp')).toBe(false);
    for (const ok of ['/audio/a.mp3', 'audio/a.ogg', './a.mp3']) expect(isUsableAudioUrl(ok), ok).toBe(true);
    for (const bad of ['', '//evil.example/a.mp3', 'https://x.example/a.mp3', 'javascript:alert(1)', 'data:audio/mp3;base64,AA', 42]) {
      expect(isUsableAudioUrl(bad), String(bad)).toBe(false);
    }
  });
});

// ===========================================================================
// Engine (fake AudioContext)
// ===========================================================================

describe('AudioEngine', () => {
  it('creates no AudioContext until unlock() (a user gesture); plays nothing before', () => {
    const e = makeEngine();
    expect(e.engine.state).toBe('idle');
    e.engine.playMusic('lobby', { theme: 'classic' });
    e.engine.playSfx('reveal', { theme: 'classic' });
    expect(e.createContext).not.toHaveBeenCalled();
    e.engine.unlock();
    expect(e.createContext).toHaveBeenCalledTimes(1);
    expect(e.engine.state).toBe('running');
    expect(e.ctx.oscillators).toHaveLength(0); // the earlier calls were dropped, not queued
    e.engine.unlock();
    expect(e.createContext).toHaveBeenCalledTimes(1); // one context per engine
  });

  it('surfaces a browser that keeps audio blocked as "suspended", and recovers on a later gesture', async () => {
    const e = makeEngine({ allowResume: false });
    const seen: string[] = [];
    e.engine.subscribe(() => seen.push(e.engine.state));
    e.engine.unlock();
    await flush();
    expect(e.engine.state).toBe('suspended');
    e.engine.playMusic('lobby', { theme: 'classic' });
    expect(e.engine.inspect().music).toBeNull();
    e.ctx.allowResume = true;
    e.engine.unlock();
    await flush();
    expect(e.engine.state).toBe('running');
    expect(seen).toEqual(['suspended', 'running']);
  });

  it('reports "unsupported" without Web Audio', () => {
    const engine = new AudioEngine({ createContext: () => null, timers: new FakeTimers() });
    engine.unlock();
    expect(engine.state).toBe('unsupported');
  });

  it('master chain: music bus under the effects bus, compressor + limiter, squared volume curve', () => {
    expect(MIX.music).toBeLessThan(MIX.sfx);
    expect(volumeToGain(0)).toBe(0);
    expect(volumeToGain(0.5)).toBeCloseTo(0.25, 12);
    expect(volumeToGain(1)).toBe(1);
    expect(volumeToGain(7)).toBe(1);
    expect(volumeToGain(Number.NaN)).toBe(0);
    const e = makeEngine();
    e.engine.setVolume(0.5);
    e.engine.unlock();
    expect(e.ctx.compressors).toHaveLength(2);
    expect(e.ctx.compressors[1].ratio.value).toBeGreaterThanOrEqual(20); // limiter
    const master = e.ctx.gains.find((g) => g.connections.includes(e.ctx.destination));
    expect(master?.gain.value).toBeCloseTo(0.25, 9);
    e.engine.setVolume(1);
    e.timers.advance(200);
    expect(master?.gain.value).toBeCloseTo(1, 9);
  });

  it('crossfades never play two tracks at full volume at once', () => {
    const e = makeEngine();
    e.engine.unlock();
    e.engine.playMusic('lobby', { theme: 'classic' });
    e.timers.advance(3000);
    const lobby = fade(e.engine.inspect().music!.fade);
    expect(lobby.gain.value).toBe(1);
    e.engine.playMusic('question', { theme: 'classic' });
    const question = fade(e.engine.inspect().music!.fade);
    expect(e.engine.inspect().music?.track).toBe('question');
    expect(e.engine.inspect().fading.map((f) => f.track)).toEqual(['lobby']);
    const t0 = e.ctx.currentTime;
    for (let t = t0; t <= t0 + 2; t += 0.002) {
      const a = lobby.gain.valueAt(t);
      const b = question.gain.valueAt(t);
      expect(a + b).toBeLessThanOrEqual(1 + 1e-9);
      expect(Math.min(a, b)).toBeLessThan(0.99);
    }
    expect(lobby.gain.valueAt(t0 + 2)).toBe(0);
    expect(question.gain.valueAt(t0 + 2)).toBe(1);
    e.timers.advance(2000);
    expect(e.engine.inspect().fading).toEqual([]); // cleaned up
    expect(lobby.disconnected).toBe(true);
  });

  it('a crossfade that interrupts a fade-in, and the near-instant podium fanfare, still never overlap at full volume', () => {
    const e = makeEngine();
    e.engine.unlock();
    e.engine.playMusic('leaderboard', { theme: 'christmas' });
    e.timers.advance(200); // still fading in
    const lb = fade(e.engine.inspect().music!.fade);
    const oscBefore = e.ctx.oscillators.length;
    e.engine.playMusic('podium', { theme: 'christmas' });
    const podium = fade(e.engine.inspect().music!.fade);
    const t0 = e.ctx.currentTime;
    for (let t = t0; t <= t0 + 1.5; t += 0.002) expect(lb.gain.valueAt(t) + podium.gain.valueAt(t)).toBeLessThanOrEqual(1 + 1e-9);
    expect(podium.gain.valueAt(t0 + 1.5)).toBe(1);
    // The fanfare's first note (brass G4) starts when its fade-in starts, so it is heard at full volume.
    e.timers.advance(1500);
    const g4 = e.ctx.oscillators
      .slice(oscBefore)
      .filter((o) => o.type === 'sawtooth' && Math.abs(o.frequency.allValues()[1] - midiToFreq(67)) < 0.01)
      .map((o) => o.startTime as number);
    const first = Math.min(...g4);
    expect(podium.gain.valueAt(first - 0.001)).toBe(0);
    expect(podium.gain.valueAt(first + 0.081)).toBe(1);
    expect(lb.gain.valueAt(first + 0.081)).toBe(0);
  });

  it('planCrossfade keeps outGain + inGain ≤ 1 for any fade lengths', () => {
    for (const fadeOutSec of [0.01, 0.2, 0.45, 0.6, 1, 2]) {
      for (const fadeInSec of [0.01, 0.08, 0.35, 0.8, 2]) {
        for (const outFrom of [1, 0.7, 0.2]) {
          const plan = planCrossfade(5, { fadeOutSec, fadeInSec, hasOutgoing: true });
          expect(plan.inStart).toBeGreaterThanOrEqual(plan.outStart);
          expect(plan.inEnd).toBeGreaterThanOrEqual(plan.outEnd);
          for (let t = 4.9; t < 5 + fadeOutSec + fadeInSec + 0.2; t += 0.001) {
            const g = crossfadeGains(plan, t, outFrom);
            expect(g.out + g.in).toBeLessThanOrEqual(1 + 1e-9);
          }
        }
      }
    }
    expect(planCrossfade(5, { fadeOutSec: 0.6, fadeInSec: 0.8, hasOutgoing: false })).toEqual({ outStart: 5, outEnd: 5, inStart: 5.05, inEnd: 5.85 });
  });

  it('pause fades out and stops scheduling; resume fades the same track back in where it was', () => {
    const e = makeEngine();
    e.engine.unlock();
    e.engine.playMusic('question', { theme: 'classic' });
    e.timers.advance(2000);
    const voice = e.engine.inspect().music!;
    e.engine.pauseMusic(0.5);
    expect(e.engine.inspect().music?.paused).toBe(true);
    e.timers.advance(700);
    expect(fade(voice.fade).gain.value).toBe(0);
    const frozen = e.ctx.oscillators.length;
    e.timers.advance(3000);
    expect(e.ctx.oscillators.length).toBe(frozen); // nothing scheduled while paused
    e.engine.resumeMusic(0.6);
    expect(e.engine.inspect().music?.fade).toBe(voice.fade); // same track, not restarted
    e.timers.advance(1000);
    expect(fade(voice.fade).gain.value).toBe(1);
    expect(e.ctx.oscillators.length).toBeGreaterThan(frozen);
  });

  it('resuming before the pause fade finished simply fades back up', () => {
    const e = makeEngine();
    e.engine.unlock();
    e.engine.playMusic('lobby', { theme: 'classic' });
    e.timers.advance(2000);
    const voice = e.engine.inspect().music!;
    e.engine.pauseMusic(0.5);
    e.timers.advance(200);
    e.engine.resumeMusic(0.6);
    e.timers.advance(1000);
    expect(fade(voice.fade).gain.value).toBe(1);
    const n = e.ctx.oscillators.length;
    e.timers.advance(1000);
    expect(e.ctx.oscillators.length).toBeGreaterThan(n);
  });

  it('tension makes the question pulse tick twice as often', () => {
    const e = makeEngine();
    e.engine.unlock();
    e.engine.playMusic('question', { theme: 'classic' });
    e.engine.setTension(3000);
    e.timers.advance(8000);
    const ticks = e.ctx.oscillators.filter((o) => o.type === 'square' && Math.abs(o.frequency.allValues()[1] - midiToFreq(93)) < 0.01);
    const per = (from: number, to: number) => ticks.filter((o) => (o.startTime as number) >= from && (o.startTime as number) < to).length;
    expect(per(3.2, 6.2)).toBeGreaterThanOrEqual(per(0.1, 3.0) * 1.8);
  });

  it('cancelSfx drops effects scheduled for later but not ones already sounding; stopAll stops everything', () => {
    const e = makeEngine();
    e.engine.unlock();
    e.engine.playSfx('countdownTick', { theme: 'classic', step: 3 });
    e.engine.playSfx('countdownTick', { theme: 'classic', step: 2, delayMs: 1000 });
    e.engine.playSfx('countdownGo', { theme: 'classic', delayMs: 3000 });
    expect(e.engine.inspect().sfx).toBe(3);
    e.timers.advance(100);
    e.engine.cancelSfx();
    expect(e.engine.inspect().sfx).toBe(1);
    const late = e.ctx.oscillators.filter((o) => (o.startTime as number) > 0.5);
    expect(late.length).toBeGreaterThan(0);
    for (const o of late) expect(o.stopTime).toBe(0);

    e.engine.playMusic('lobby', { theme: 'classic' });
    e.timers.advance(1500);
    const music = e.engine.inspect().music!;
    e.engine.stopAll(0.3);
    expect(e.engine.inspect().music).toBeNull();
    expect(e.engine.inspect().sfx).toBe(0);
    e.timers.advance(500);
    expect(fade(music.fade).gain.value).toBe(0);
  });

  it('plays a configured file instead of the synth (looped for music), and falls back to the synth when it fails', async () => {
    const fetched: string[] = [];
    const manifest: AudioManifest = { files: { lobby: '/audio/lobby.mp3', reveal: '/audio/reveal.mp3', question: '/audio/missing.mp3' }, christmas: { lobby: '/audio/lobby-xmas.mp3' } };
    const e = makeEngine({
      manifest,
      fetch: async (url) => {
        fetched.push(url);
        if (url.includes('missing')) throw new Error('404');
        return new TextEncoder().encode(url).buffer as ArrayBuffer;
      },
    });
    e.engine.unlock();
    // Requested while still downloading: starts as soon as the file is ready.
    e.engine.playMusic('lobby', { theme: 'classic' });
    expect(e.engine.inspect().music).toBeNull();
    await flush();
    expect(fetched.sort()).toEqual(['/audio/lobby-xmas.mp3', '/audio/lobby.mp3', '/audio/missing.mp3', '/audio/reveal.mp3']);
    expect(e.engine.inspect().music?.track).toBe('lobby');
    const lobbySrc = e.ctx.bufferSources.find((s) => s.buffer?.tag === '/audio/lobby.mp3');
    expect(lobbySrc?.loop).toBe(true);
    e.timers.advance(2000);
    expect(e.ctx.oscillators).toHaveLength(0); // no synth

    e.engine.playMusic('lobby', { theme: 'christmas' });
    expect(e.ctx.bufferSources.some((s) => s.buffer?.tag === '/audio/lobby-xmas.mp3')).toBe(true);

    e.engine.playSfx('reveal', { theme: 'classic' });
    const revealSrc = e.ctx.bufferSources.find((s) => s.buffer?.tag === '/audio/reveal.mp3');
    expect(revealSrc?.loop).toBe(false);

    e.engine.playMusic('question', { theme: 'classic' }); // its file failed → synth
    e.timers.advance(1000);
    expect(e.engine.inspect().music?.track).toBe('question');
    expect(e.ctx.oscillators.length).toBeGreaterThan(0);
  });

  it('a file that cannot be decoded also falls back to the synth', async () => {
    const e = makeEngine({ manifest: { files: { podium: '/audio/podium.mp3' }, christmas: {} }, fetch: async () => new ArrayBuffer(4) });
    e.engine.unlock();
    e.ctx.decodeFails = true;
    e.engine.playMusic('podium', { theme: 'classic' });
    await flush();
    e.timers.advance(1000);
    expect(e.engine.inspect().music?.track).toBe('podium');
    expect(e.ctx.oscillators.length).toBeGreaterThan(0);
  });

  it('dispose stops everything, closes the context and ignores later calls', () => {
    const e = makeEngine();
    e.engine.unlock();
    e.engine.playMusic('lobby', { theme: 'classic' });
    e.timers.advance(500);
    e.engine.dispose();
    expect(e.engine.state).toBe('closed');
    e.timers.advance(500);
    expect(e.ctx.state).toBe('closed');
    expect(e.timers.activeIntervals).toBe(0); // no sequencer left running
    e.engine.playMusic('podium', { theme: 'classic' });
    e.engine.unlock();
    expect(e.engine.inspect().music).toBeNull();
  });
});

// ===========================================================================
// Director (fake engine)
// ===========================================================================

type Call = [string, ...unknown[]];

class FakeEngine implements AudioEngineLike {
  calls: Call[] = [];
  playMusic(track: MusicTrackId, o: PlayMusicOptions) {
    this.calls.push(['playMusic', track, o.theme]);
  }
  pauseMusic() {
    this.calls.push(['pauseMusic']);
  }
  resumeMusic() {
    this.calls.push(['resumeMusic']);
  }
  stopMusic(f?: number) {
    this.calls.push(['stopMusic', f]);
  }
  setTension(d: number | null) {
    this.calls.push(['setTension', d]);
  }
  playSfx(id: string, o: PlaySfxOptions) {
    this.calls.push(o.step !== undefined ? ['playSfx', id, o.delayMs ?? 0, o.step] : ['playSfx', id, o.delayMs ?? 0]);
  }
  cancelSfx() {
    this.calls.push(['cancelSfx']);
  }
  stopAll(f?: number) {
    this.calls.push(['stopAll', f]);
  }
  take(): Call[] {
    const c = this.calls;
    this.calls = [];
    return c;
  }
}

function sv(phase: DirectorView['phase'], extra: Partial<DirectorView> = {}): DirectorView {
  return { phase, questionIndex: phase === 'LOBBY' ? -1 : 0, theme: 'classic', countdownEndsAt: null, deadline: null, ...extra };
}

function director(now = { t: 1_000_000 }) {
  const engine = new FakeEngine();
  const d = new AudioDirector(engine, { now: () => now.t });
  d.setActive(true);
  return { engine, d, now };
}

describe('AudioDirector', () => {
  it('maps every phase to its music', () => {
    expect(musicForPhase('LOBBY')).toBe('lobby');
    expect(musicForPhase('QUESTION_OPEN')).toBe('question');
    expect(musicForPhase('LEADERBOARD')).toBe('leaderboard');
    expect(musicForPhase('FINISHED')).toBe('podium');
    for (const p of ['COUNTDOWN', 'ANSWER_LOCKED', 'REVEAL', 'PAUSED', 'CANCELLED'] as const) expect(musicForPhase(p)).toBeNull();
  });

  it('a whole game: lobby → countdown → question → lock → reveal → leaderboard → … → podium', () => {
    const { engine, d, now } = director();
    const T = now.t;
    d.update(sv('LOBBY'));
    expect(engine.take()).toEqual([['playMusic', 'lobby', 'classic']]);

    d.update(sv('COUNTDOWN', { countdownEndsAt: T + 3000 }));
    expect(engine.take()).toEqual([
      ['stopMusic', FADES.countdown],
      ['playSfx', 'countdownTick', 0, 3],
      ['playSfx', 'countdownTick', 1000, 2],
      ['playSfx', 'countdownTick', 2000, 1],
      ['playSfx', 'countdownGo', 3000],
    ]);

    now.t = T + 3050;
    d.update(sv('QUESTION_OPEN', { deadline: T + 23_050 }));
    expect(engine.take()).toEqual([['playMusic', 'question', 'classic'], ['setTension', 20_000 - TENSION_LEAD_MS]]);

    now.t = T + 10_000;
    d.update(sv('ANSWER_LOCKED', { deadline: T + 23_050 }));
    expect(engine.take()).toEqual([['playSfx', 'timeUp', 0], ['stopMusic', FADES.lock]]);
    now.t = T + 10_100;
    d.update(sv('REVEAL'));
    expect(engine.take()).toEqual([['playSfx', 'reveal', STING_AFTER_LOCK_MS - 100]]);

    d.update(sv('LEADERBOARD'));
    expect(engine.take()).toEqual([['playMusic', 'leaderboard', 'classic']]);

    d.update(sv('COUNTDOWN', { questionIndex: 1, countdownEndsAt: now.t + 3000 }));
    expect(engine.take()[0]).toEqual(['stopMusic', FADES.countdown]);
    d.update(sv('QUESTION_OPEN', { questionIndex: 1, deadline: now.t + 20_000 }));
    expect(engine.take()[0]).toEqual(['playMusic', 'question', 'classic']); // restarted for the new question
    d.update(sv('REVEAL', { questionIndex: 1 })); // lock arrived together with the reveal
    expect(engine.take()).toEqual([['playSfx', 'timeUp', 0], ['playSfx', 'reveal', STING_AFTER_LOCK_MS], ['stopMusic', FADES.lock]]);
    d.update(sv('LEADERBOARD', { questionIndex: 1 }));
    engine.take();
    d.update(sv('FINISHED', { questionIndex: 1 }));
    expect(engine.take()).toEqual([['playMusic', 'podium', 'classic']]); // crossfade from the leaderboard
  });

  it('re-renders with the same phase (answer counts, roster…) never restart anything', () => {
    const { engine, d, now } = director();
    for (const v of [
      sv('LOBBY'),
      sv('COUNTDOWN', { countdownEndsAt: now.t + 3000 }),
      sv('QUESTION_OPEN', { deadline: now.t + 20_000 }),
      sv('REVEAL'),
      sv('LEADERBOARD'),
      sv('FINISHED'),
    ]) {
      d.update(v);
      engine.take();
      d.update({ ...v });
      d.update({ ...v });
      expect(engine.take(), v.phase).toEqual([]);
    }
  });

  it('the music restarts for every new question, but not for the same question', () => {
    const { engine, d, now } = director();
    d.update(sv('QUESTION_OPEN', { questionIndex: 2, deadline: now.t + 20_000 }));
    expect(engine.take()[0]).toEqual(['playMusic', 'question', 'classic']);
    d.update(sv('QUESTION_OPEN', { questionIndex: 2, deadline: now.t + 20_000 }));
    expect(engine.take()).toEqual([]);
    d.update(sv('QUESTION_OPEN', { questionIndex: 3, deadline: now.t + 20_000 }));
    expect(engine.take()[0]).toEqual(['playMusic', 'question', 'classic']);
  });

  it('countdown beats follow the SERVER countdown (clock offset) and skip beats already past', () => {
    const { engine, d, now } = director();
    // Server clock 2 s ahead of this computer; the view arrived 400 ms into a 3 s countdown.
    const serverNow = now.t + 2000;
    d.update(sv('COUNTDOWN', { countdownEndsAt: serverNow + 2600 }), 2000);
    expect(engine.take()).toEqual([
      // "3" was 400 ms ago: skipped. No music was playing, so nothing to fade.
      ['playSfx', 'countdownTick', 600, 2],
      ['playSfx', 'countdownTick', 1600, 1],
      ['playSfx', 'countdownGo', 2600],
    ]);
    expect(countdownBeats(10_000, 7_050)).toEqual([
      { id: 'countdownTick', delayMs: 0, step: 3 }, // 50 ms late: still plays, right away
      { id: 'countdownTick', delayMs: 950, step: 2 },
      { id: 'countdownTick', delayMs: 1950, step: 1 },
      { id: 'countdownGo', delayMs: 2950 },
    ]);
    expect(countdownBeats(10_000, 9_500)).toEqual([{ id: 'countdownGo', delayMs: 500 }]); // "1" already passed
    expect(countdownBeats(10_000, 10_050)).toEqual([{ id: 'countdownGo', delayMs: 0 }]);
    expect(countdownBeats(10_000, 10_500)).toEqual([]);
    expect(countdownBeats(15_000, 10_000).filter((b) => b.id === 'countdownTick')).toHaveLength(5); // 5 s countdown
  });

  it('pause fades the music and drops pending beats; resume brings the SAME question track back', () => {
    const { engine, d, now } = director();
    d.update(sv('QUESTION_OPEN', { deadline: now.t + 20_000 }));
    engine.take();
    d.update(sv('PAUSED'));
    expect(engine.take()).toEqual([['pauseMusic'], ['setTension', null]]);
    d.update(sv('PAUSED'));
    expect(engine.take()).toEqual([]);
    now.t += 60_000;
    d.update(sv('QUESTION_OPEN', { deadline: now.t + 12_000 }));
    expect(engine.take()).toEqual([['resumeMusic'], ['setTension', 12_000 - TENSION_LEAD_MS]]);

    // Paused during the countdown: the remaining beats are cancelled and re-planned on resume.
    d.update(sv('LEADERBOARD'));
    d.update(sv('COUNTDOWN', { questionIndex: 1, countdownEndsAt: now.t + 3000 }));
    engine.take();
    now.t += 1000;
    d.update(sv('PAUSED', { questionIndex: 1 }));
    expect(engine.take()).toEqual([['cancelSfx']]);
    now.t += 30_000;
    d.update(sv('COUNTDOWN', { questionIndex: 1, countdownEndsAt: now.t + 2000 }));
    expect(engine.take()).toEqual([
      ['playSfx', 'countdownTick', 0, 2],
      ['playSfx', 'countdownTick', 1000, 1],
      ['playSfx', 'countdownGo', 2000],
    ]);
  });

  it('cancel stops everything once', () => {
    const { engine, d } = director();
    d.update(sv('LEADERBOARD'));
    engine.take();
    d.update(sv('CANCELLED'));
    expect(engine.take()).toEqual([['stopAll', FADES.cancel]]);
    d.update(sv('CANCELLED'));
    expect(engine.take()).toEqual([]);
  });

  it('opening mid-game picks up the music without replaying one-shot effects', () => {
    const { engine, d } = director();
    d.update(sv('REVEAL'));
    expect(engine.take()).toEqual([]);
    d.update(sv('LEADERBOARD'));
    expect(engine.take()).toEqual([['playMusic', 'leaderboard', 'classic']]);
  });

  it('inactive (sound off / another window / audio locked): silent; activating resumes the current phase', () => {
    const engine = new FakeEngine();
    const now = { t: 5_000 };
    const d = new AudioDirector(engine, { now: () => now.t });
    d.update(sv('LOBBY', { theme: 'christmas' }));
    d.update(sv('QUESTION_OPEN', { theme: 'christmas', deadline: now.t + 20_000 }));
    d.update(sv('ANSWER_LOCKED', { theme: 'christmas' }));
    d.update(sv('LEADERBOARD', { theme: 'christmas' }));
    expect(engine.take()).toEqual([]);
    d.setActive(true);
    expect(engine.take()).toEqual([['playMusic', 'leaderboard', 'christmas']]); // no time's-up / sting catch-up
    d.setActive(false);
    expect(engine.take()).toEqual([['stopAll', FADES.deactivate]]);
    d.setActive(true);
    expect(engine.take()).toEqual([['playMusic', 'leaderboard', 'christmas']]);
    d.dispose();
    expect(engine.take()).toEqual([['stopAll', 0.1]]);
    d.update(sv('FINISHED'));
    expect(engine.take()).toEqual([]);
  });

  it('activated mid-countdown: schedules only the beats still to come', () => {
    const engine = new FakeEngine();
    const now = { t: 50_000 };
    const d = new AudioDirector(engine, { now: () => now.t });
    d.update(sv('COUNTDOWN', { countdownEndsAt: 51_500 }));
    d.setActive(true);
    expect(engine.take()).toEqual([
      ['playSfx', 'countdownTick', 500, 1],
      ['playSfx', 'countdownGo', 1500],
    ]);
  });
});

// ===========================================================================
// Settings + claim
// ===========================================================================

class FakeStorage implements Storage {
  private map = new Map<string, string>();
  blocked = false;
  get length() {
    return this.map.size;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string) {
    if (this.blocked) throw new Error('SecurityError');
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    if (this.blocked) throw new Error('QuotaExceededError');
    this.map.set(k, String(v));
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  clear() {
    this.map.clear();
  }
}

const win = dom.window as unknown as Record<string, unknown> & EventTarget;
let local = new FakeStorage();
let session = new FakeStorage();

beforeEach(() => {
  local = new FakeStorage();
  session = new FakeStorage();
  win.localStorage = local;
  win.sessionStorage = session;
  resetSoundSettingsCache();
});

describe('sound settings (localStorage "rally:sound")', () => {
  it('defaults to on at 60 %', () => {
    expect(DEFAULT_SOUND_SETTINGS).toEqual({ enabled: true, volume: 0.6 });
    expect(loadSoundSettings()).toEqual({ enabled: true, volume: 0.6 });
    expect(SOUND_STORAGE_KEY).toBe('rally:sound');
  });

  it('saves and reloads { enabled, volume }', () => {
    saveSoundSettings({ volume: 0.35 });
    saveSoundSettings({ enabled: false });
    expect(JSON.parse(local.getItem('rally:sound') as string)).toEqual({ enabled: false, volume: 0.35 });
    resetSoundSettingsCache();
    expect(getSoundSettingsSnapshot()).toEqual({ enabled: false, volume: 0.35 });
  });

  it('survives garbage, out-of-range values and blocked storage', () => {
    local.setItem('rally:sound', '{nope');
    expect(loadSoundSettings()).toEqual(DEFAULT_SOUND_SETTINGS);
    local.setItem('rally:sound', JSON.stringify({ enabled: 'yes', volume: 9, extra: 1 }));
    expect(loadSoundSettings()).toEqual({ enabled: true, volume: 1 });
    expect(normalizeSoundSettings({ volume: -2 })).toEqual({ enabled: true, volume: 0 });
    expect(normalizeSoundSettings(null)).toEqual(DEFAULT_SOUND_SETTINGS);
    expect(clampVolume('0.25')).toBe(0.25);
    expect(clampVolume(Number.NaN)).toBe(0.6);
    local.blocked = true;
    expect(loadSoundSettings()).toEqual(DEFAULT_SOUND_SETTINGS);
    expect(saveSoundSettings({ volume: 0.2 })).toEqual({ enabled: true, volume: 0.2 }); // still applies to this page
    expect(getSoundSettingsSnapshot().volume).toBe(0.2);
  });

  it('notifies subscribers and follows other tabs (storage event)', () => {
    const seen: number[] = [];
    const off = subscribeSoundSettings(() => seen.push(getSoundSettingsSnapshot().volume));
    saveSoundSettings({ volume: 0.4 });
    saveSoundSettings({ volume: 0.4 }); // unchanged → no notification
    local.setItem('rally:sound', JSON.stringify({ enabled: true, volume: 0.9 }));
    const ev = new Event('storage') as Event & { key: string };
    Object.defineProperty(ev, 'key', { value: 'rally:sound' });
    win.dispatchEvent(ev);
    expect(seen).toEqual([0.4, 0.9]);
    off();
  });

  it('the projector opt-in is per tab (sessionStorage) and off by default', () => {
    expect(loadDisplaySoundOn()).toBe(false);
    saveDisplaySoundOn(true);
    expect(session.getItem(DISPLAY_SOUND_KEY)).toBe('1');
    expect(loadDisplaySoundOn()).toBe(true);
    expect(local.getItem(DISPLAY_SOUND_KEY)).toBeNull();
  });
});

/** In-memory BroadcastChannel hub (synchronous delivery to every OTHER channel with the same name). */
class FakeHub {
  channels = new Set<FakeChannel>();
  log: unknown[] = [];
  channel(): FakeChannel {
    const c = new FakeChannel(this);
    this.channels.add(c);
    return c;
  }
}
class FakeChannel implements ChannelLike {
  readonly hub: FakeHub;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  closed = false;
  constructor(hub: FakeHub) {
    this.hub = hub;
  }
  postMessage(message: unknown) {
    if (this.closed) throw new Error('InvalidStateError');
    this.hub.log.push(message);
    for (const c of [...this.hub.channels]) if (c !== this && !c.closed) c.onmessage?.({ data: structuredClone(message) });
  }
  close() {
    this.closed = true;
    this.hub.channels.delete(this);
  }
}

function claimWorld() {
  const hub = new FakeHub();
  let clock = 1000;
  const timers: Array<{ fn: () => void; due: number; id: number }> = [];
  let id = 0;
  const make = (name: string) => {
    const states: ClaimState[] = [];
    const claim = new SoundClaim({
      channel: hub.channel(),
      id: name,
      now: () => clock,
      setTimer: (fn, ms) => {
        timers.push({ fn, due: clock + ms, id: ++id });
        return id;
      },
      clearTimer: (h) => {
        const i = timers.findIndex((t) => t.id === h);
        if (i >= 0) timers.splice(i, 1);
      },
      onChange: (s) => states.push(s),
    });
    return { claim, states };
  };
  const tick = (ms: number) => {
    clock += ms;
    for (const t of [...timers].sort((a, b) => a.due - b.due)) {
      if (t.due <= clock) {
        timers.splice(timers.indexOf(t), 1);
        t.fn();
      }
    }
  };
  return { hub, make, tick, setClock: (t: number) => (clock = t) };
}

describe('one playing window per browser (BroadcastChannel claim)', () => {
  it('uses the "rally-audio" channel', () => {
    expect(AUDIO_CHANNEL_NAME).toBe('rally-audio');
  });

  it('a window opened with sound on takes the sound only if nobody else is playing', () => {
    const w = claimWorld();
    const host = w.make('host');
    host.claim.setWants(true);
    expect(host.claim.state).toMatchObject({ owner: false, probing: true });
    w.tick(PROBE_MS);
    expect(host.claim.state).toMatchObject({ owner: true, yielded: false, probing: false });

    const tab2 = w.make('tab2'); // e.g. the host page opened again in another tab
    tab2.claim.setWants(true);
    expect(tab2.claim.state).toMatchObject({ owner: false, yielded: true }); // host answered "playing"
    w.tick(PROBE_MS * 3);
    expect(tab2.claim.state.owner).toBe(false);
    expect(host.claim.state.owner).toBe(true);
  });

  it('the most recently ENABLED window plays; the others mute themselves', () => {
    const w = claimWorld();
    const host = w.make('host');
    host.claim.setWants(true, true);
    const display = w.make('display');
    w.tick(10);
    display.claim.setWants(true, true); // "Play sound on this screen"
    expect(display.claim.state.owner).toBe(true);
    expect(host.claim.state).toMatchObject({ owner: false, yielded: true, wants: true });
    w.tick(10);
    host.claim.setWants(true, true); // host clicks Sound on again: takes it back
    expect(host.claim.state.owner).toBe(true);
    expect(display.claim.state).toMatchObject({ owner: false, yielded: true });
  });

  it('when the playing window turns sound off or closes, a window that still wants sound takes over', () => {
    const w = claimWorld();
    const host = w.make('host');
    host.claim.setWants(true, true);
    const display = w.make('display');
    w.tick(5);
    display.claim.setWants(true, true);
    expect(host.claim.state.yielded).toBe(true);
    display.claim.setWants(false, true);
    expect(host.claim.state.owner).toBe(true);
    expect(display.claim.state).toMatchObject({ owner: false, wants: false, yielded: false });

    w.tick(5);
    display.claim.setWants(true, true);
    expect(host.claim.state.owner).toBe(false);
    display.claim.dispose(); // window closed
    expect(host.claim.state.owner).toBe(true);
    expect(w.hub.log.at(-2)).toEqual({ type: 'release', id: 'display' });
  });

  it('two windows claiming at the same instant end with exactly one player', () => {
    const w = claimWorld();
    const a = w.make('a');
    const b = w.make('b');
    const c = w.make('c');
    // b and c yielded; a plays and then releases: b and c re-claim at the same millisecond.
    a.claim.setWants(true, true);
    b.claim.setWants(true);
    c.claim.setWants(true);
    expect([a, b, c].map((x) => x.claim.state.owner)).toEqual([true, false, false]);
    a.claim.setWants(false, true);
    const owners = [b, c].filter((x) => x.claim.state.owner);
    expect(owners).toHaveLength(1);
    expect(owners[0]).toBe(c); // same time → the larger id wins, consistently in every window
    expect(isNewerClaim(5, 'b', 5, 'a')).toBe(true);
    expect(isNewerClaim(4, 'z', 5, 'a')).toBe(false);
  });

  it('ignores its own and malformed messages; never steals without a click', () => {
    const w = claimWorld();
    const host = w.make('host');
    host.claim.setWants(true, true);
    const ch = w.hub.channel();
    ch.postMessage({ type: 'claim', id: 'x' }); // no time
    ch.postMessage('hello');
    ch.postMessage({ type: 'claim', id: 'host', at: 99_999 }); // spoofed own id
    expect(host.claim.state.owner).toBe(true);
    host.claim.setWants(true); // a re-render with the setting still on
    expect(host.claim.state.owner).toBe(true);
  });

  it('without BroadcastChannel every window that wants sound plays', () => {
    const states: ClaimState[] = [];
    const c = new SoundClaim({ channel: null, onChange: (s) => states.push(s) });
    c.setWants(true);
    expect(c.state).toMatchObject({ owner: true, yielded: false });
    c.setWants(false);
    expect(c.state.owner).toBe(false);
    expect(states.length).toBe(2);
  });
});

describe('autoplay gate', () => {
  const base = { supported: true, wants: true, owner: true, engineState: 'idle' as const };
  it('"Click to enable sound" only when this window should play and audio is still locked', () => {
    expect(computeNeedsUnlock(base)).toBe(true);
    expect(computeNeedsUnlock({ ...base, engineState: 'suspended' })).toBe(true);
    expect(computeNeedsUnlock({ ...base, engineState: 'running' })).toBe(false);
    expect(computeNeedsUnlock({ ...base, wants: false })).toBe(false);
    expect(computeNeedsUnlock({ ...base, owner: false })).toBe(false);
    expect(computeNeedsUnlock({ ...base, supported: false })).toBe(false);
    expect(computeNeedsUnlock({ ...base, engineState: 'unsupported' })).toBe(false);
    expect(computeActive({ ...base, engineState: 'running' })).toBe(true);
    expect(computeActive(base)).toBe(false);
    expect(computeActive({ ...base, engineState: 'running', owner: false })).toBe(false);
  });
});

// ===========================================================================
// React: hook (fake DOM) + controls (server render)
// ===========================================================================

function stageView(phase: StageView['phase'], extra: Partial<HostView> = {}): HostView {
  return {
    role: 'host',
    theme: 'classic',
    cast: [...DEFAULT_CAST],
    sessionId: 's1',
    pin: '482913',
    joinUrl: 'http://rally.test/join/482913',
    quizTitle: 'Quiz',
    phase,
    pausedFrom: null,
    questionIndex: -1,
    totalQuestions: 5,
    question: null,
    countdownEndsAt: null,
    deadline: null,
    pausedRemainingMs: null,
    answeredCount: 0,
    playerCount: 2,
    reveal: null,
    leaderboard: null,
    podium: null,
    joinLocked: false,
    roster: [],
    standings: null,
    ...extra,
  };
}

describe('useGameAudio (fake DOM)', () => {
  let hub: FakeHub;

  beforeEach(() => {
    FakeAudioContext.instances = [];
    FakeAudioContext.allowResume = true;
    win.AudioContext = FakeAudioContext;
    hub = new FakeHub();
    const h = hub;
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        constructor() {
          return h.channel();
        }
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete win.AudioContext;
  });

  function mount(role: 'host' | 'display', view: HostView) {
    const latest: { audio: GameAudioControls | null } = { audio: null };
    function Probe(props: { view: HostView }) {
      latest.audio = useGameAudio({ view: props.view, clockOffsetMs: 0, role });
      return null;
    }
    const container = dom.document.createElement('div');
    dom.document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    act(() => root.render(createElement(Probe, { view })));
    return {
      get audio(): GameAudioControls {
        if (!latest.audio) throw new Error('not rendered');
        return latest.audio;
      },
      rerender: (v: HostView) => act(() => root.render(createElement(Probe, { view: v }))),
      unmount: () => act(() => root.unmount()),
    };
  }
  const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
  const gesture = (type = 'pointerdown') => act(() => void win.dispatchEvent(new Event(type)));

  it('host: on by default, no AudioContext until a gesture, then lobby music; stops on unmount', async () => {
    const page = mount('host', stageView('LOBBY'));
    await wait(PROBE_MS + 50);
    expect(page.audio.on).toBe(true);
    expect(page.audio.needsUnlock).toBe(true); // "Click to enable sound"
    expect(FakeAudioContext.instances).toHaveLength(0); // lazy
    await gesture();
    await wait(10);
    expect(FakeAudioContext.instances).toHaveLength(1);
    expect(page.audio.engineState).toBe('running');
    expect(page.audio.needsUnlock).toBe(false);
    const ctx = FakeAudioContext.instances[0];
    expect(ctx.oscillators.length).toBeGreaterThan(0); // lobby groove scheduled
    page.unmount();
    await wait(200);
    expect(ctx.state).toBe('closed');
    expect(hub.channels.size).toBe(0);
  });

  it('autoplay still blocked after the gesture: the "suspended" state keeps the unlock prompt up', async () => {
    FakeAudioContext.allowResume = false;
    const page = mount('host', stageView('LOBBY'));
    await wait(PROBE_MS + 50);
    await gesture('keydown');
    await wait(10);
    expect(page.audio.engineState).toBe('suspended');
    expect(page.audio.needsUnlock).toBe(true);
    FakeAudioContext.instances[0].allowResume = true;
    act(() => page.audio.unlock()); // the chip
    await wait(10);
    expect(page.audio.engineState).toBe('running');
    expect(page.audio.needsUnlock).toBe(false);
    page.unmount();
  });

  it('host toggle + volume persist in localStorage; turning sound off silences it', async () => {
    const page = mount('host', stageView('LOBBY'));
    await wait(PROBE_MS + 50);
    await gesture();
    act(() => page.audio.setVolume(0.3));
    expect(JSON.parse(local.getItem('rally:sound') as string)).toEqual({ enabled: true, volume: 0.3 });
    expect(page.audio.volume).toBe(0.3);
    act(() => page.audio.toggle());
    expect(page.audio.on).toBe(false);
    expect(JSON.parse(local.getItem('rally:sound') as string)).toEqual({ enabled: false, volume: 0.3 });
    expect(page.audio.needsUnlock).toBe(false);
    act(() => page.audio.toggle());
    expect(page.audio.on).toBe(true);
    page.unmount();
  });

  it('projector: off by default; "Play sound on this screen" takes the sound from the host window', async () => {
    const host = mount('host', stageView('LOBBY'));
    await wait(PROBE_MS + 50);
    await gesture();
    expect(host.audio.on).toBe(true);
    const display = mount('display', { ...stageView('LOBBY'), role: 'display' } as unknown as HostView);
    await wait(PROBE_MS + 50);
    expect(display.audio.on).toBe(false);
    expect(display.audio.needsUnlock).toBe(false);
    act(() => display.audio.setOn(true)); // the click unlocks audio for this window too
    await wait(10);
    expect(display.audio.on).toBe(true);
    expect(display.audio.engineState).toBe('running');
    expect(session.getItem('rally:sound:display')).toBe('1');
    expect(host.audio.on).toBe(false);
    expect(host.audio.yielded).toBe(true);
    display.unmount(); // closing the projector hands the sound back
    await wait(10);
    expect(host.audio.on).toBe(true);
    expect(host.audio.yielded).toBe(false);
    host.unmount();
  });

  it('no Web Audio: controls report unsupported and nothing is created', async () => {
    delete win.AudioContext;
    const page = mount('host', stageView('LOBBY'));
    await gesture();
    expect(page.audio.supported).toBe(false);
    expect(page.audio.on).toBe(false);
    expect(page.audio.needsUnlock).toBe(false);
    expect(renderToString(createElement(SoundControls, { audio: page.audio }))).toBe('');
    page.unmount();
  });
});

function controls(over: Partial<GameAudioControls> = {}): GameAudioControls {
  const noop = () => {};
  return {
    role: 'host',
    supported: true,
    on: true,
    yielded: false,
    needsUnlock: false,
    volume: 0.6,
    engineState: 'running',
    toggle: noop,
    setOn: noop,
    setVolume: noop,
    unlock: noop,
    ...over,
  };
}

function render(node: ReactNode): string {
  const router = createMemoryRouter([{ path: '*', element: node }], { initialEntries: ['/'] });
  return renderToString(createElement(RouterProvider, { router })).replace(/<!-- -->/g, '');
}

function bar(sound: GameAudioControls | undefined, collapsed = false, theme: ThemeName = 'classic') {
  const view = stageView('LOBBY', { theme });
  const noop = () => {};
  return render(
    createElement(HostControlBar, {
      view,
      status: 'online',
      primary: hostPrimaryAction(view),
      pending: null,
      onAction: noop,
      onPrimary: noop,
      onRequestEndGame: noop,
      onRequestFinishEarly: noop,
      onToggleLock: noop,
      lockPending: false,
      onOpenRoster: noop,
      onCopyJoinLink: noop,
      collapsed,
      onCollapsedChange: noop,
      fullscreen: { supported: false, active: false, toggle: noop },
      sound,
    }),
  );
}

describe('sound controls in the presenter bar and on the projector', () => {
  afterAll(() => resetTestTheme());

  for (const theme of ['classic', 'christmas'] as const) {
    it(`${theme}: Sound toggle (aria-pressed, speaker icon) + labelled volume slider; Santa mode untouched`, () => {
      setTestTheme(theme);
      const html = bar(controls(), false, theme);
      expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>.*?<svg[^>]*data-muted="false".*?Sound.*?On/);
      expect(html).toMatch(/<label for="([^"]+)" class="sr-only">Sound volume<\/label><input id="\1" type="range" min="0" max="100" step="5"[^>]*aria-valuetext="60%"[^>]*value="60"/);
      expect(html).toContain(`title="${SOUND_DEVICE_HINT}"`);
      expect(html).not.toContain(UNLOCK_LABEL);
      expect(html).toContain('Start game');
      if (theme === 'christmas') expect(html).toMatch(/aria-haspopup="dialog"[^>]*>.*Santa mode/);
      else expect(html).not.toMatch(/santa/i);

      const off = bar(controls({ on: false }), false, theme);
      expect(off).toMatch(/aria-pressed="false"[^>]*>.*?data-muted="true".*?Sound.*?Off/);
    });
  }

  it('compact in the bars: one-click toggle inline, the volume slider behind a disclosure (no extra row)', () => {
    setTestTheme('classic');
    const html = renderToString(createElement(SoundControls, { audio: controls() }));
    // Presenter bar: just the speaker below 2xl (label for screen readers), "Sound On" from 2xl.
    expect(html).toMatch(/<button[^>]*class="[^"]*max-2xl:px-2\.5"[^>]*aria-pressed="true"/);
    expect(html).toContain('<span class="max-2xl:sr-only">Sound</span>');
    expect(html).toMatch(/<span aria-hidden="true" class="[^"]*max-2xl:hidden">On<\/span>/);
    // The slider lives in a closed popover, opened by a small aria-expanded button.
    const disclosure = html.match(/<button type="button" aria-expanded="false" aria-controls="([^"]+)" title="Volume 60%" data-sound-volume=""/);
    expect(disclosure).not.toBeNull();
    expect(html).toContain(`<div id="${disclosure![1]}" hidden="" class="hidden absolute z-40 w-60`);
    expect(html).toMatch(/hidden="" class="hidden [^"]*left-0 bottom-full mb-2"[^>]*><label for="[^"]+" class="sr-only">Sound volume<\/label><input/);
    expect(html).toContain('<span class="sr-only">Volume, 60%</span>');
    expect(html).not.toContain('w-24'); // no inline slider any more
    // Projector: the full label stays, the popover opens downwards from the top-right corner.
    const display = renderToString(createElement(SoundControls, { audio: controls({ role: 'display' }), variant: 'display' }));
    expect(display).toContain('<span>Play sound on this screen</span>');
    expect(display).not.toContain('max-2xl:');
    expect(display).toMatch(/hidden="" class="hidden [^"]*right-0 top-full mt-2"/);
  });

  it('"Click to enable sound" while audio is blocked, also on the collapsed bar', () => {
    setTestTheme('classic');
    const locked = controls({ needsUnlock: true, engineState: 'idle' });
    expect(bar(locked)).toContain(UNLOCK_LABEL);
    const collapsed = bar(locked, true);
    expect(collapsed).toContain(UNLOCK_LABEL);
    expect(collapsed).toContain('Show controls');
    expect(bar(controls(), true)).not.toContain(UNLOCK_LABEL);
  });

  it('another window has the sound: the toggle shows off with a hint', () => {
    const html = renderToString(createElement(SoundControls, { audio: controls({ on: false, yielded: true }) }));
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain(YIELDED_LABEL);
  });

  it('without the sound prop the bar is exactly as before (no sound controls)', () => {
    const html = bar(undefined);
    expect(html).not.toContain('Sound volume');
    expect(html).not.toContain('aria-pressed');
    expect(bar(undefined, true)).not.toContain(UNLOCK_LABEL);
  });

  it('projector variant: "Play sound on this screen", volume only once on, dimmed when idle but the unlock chip stays', () => {
    const off = renderToString(createElement(SoundControls, { audio: controls({ role: 'display', on: false }), variant: 'display' }));
    expect(off).toContain('Play sound on this screen');
    expect(off).toContain('aria-pressed="false"');
    expect(off).not.toContain('type="range"');
    const on = renderToString(createElement(SoundControls, { audio: controls({ role: 'display' }), variant: 'display' }));
    expect(on).toContain('type="range"');
    const idle = renderToString(createElement(SoundControls, { audio: controls({ role: 'display', needsUnlock: true }), variant: 'display', dimmed: true }));
    expect(idle).toMatch(/opacity-0.*Play sound on this screen/);
    expect(idle).toMatch(/<button type="button" data-sound-unlock=""[^>]*>.*Click to enable sound/);
  });
});
