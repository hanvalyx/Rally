/**
 * AudioEngine — owns the (lazy) AudioContext and the mix:
 *
 *   music voice(s) ─ fade ─┐
 *                          ├─ musicBus (low) ─┐
 *   effects ───────────────┴─ sfxBus (high) ──┴─ trim ─ compressor ─ limiter ─ master (volume) ─ speakers
 *
 * - The AudioContext is created / resumed only from unlock(), which callers invoke from a user
 *   gesture (browsers block audio until then). Until it runs, every play call is ignored and
 *   `state` says why ('idle' = not created yet, 'suspended' = blocked / interrupted).
 * - One music track at a time. playMusic() crossfades: the old track fades out while the new one
 *   fades in, and the new one only reaches full volume once the old one is silent (planCrossfade),
 *   so two tracks are never heard at full volume together.
 * - Each cue plays the file configured in manifest.ts when it is set and decodes, else the synth.
 * - Effects can be scheduled ahead (countdown ticks on the server's countdown) and cancelled.
 */
import type { ThemeName } from '../../../shared/theme.ts';
import { AUDIO_MANIFEST, manifestUrls, resolveAudioFile, type AudioManifest, type MusicTrackId, type ResolvedAudioFile, type SfxId } from './manifest.ts';
import { Sequencer, type SequencerTimers, type TrackDefinition } from './sequencer.ts';
import { SYNTH_SFX } from './sfx.ts';
import { createNoiseBuffer, playNotes, type VoiceTarget } from './synth.ts';
import { synthTrack } from './tracks/index.ts';

export type EngineState = 'idle' | 'suspended' | 'running' | 'unsupported' | 'closed';

export interface PlayMusicOptions {
  theme: ThemeName;
  fadeInSec?: number;
  /** Fade-out of the track being replaced. */
  fadeOutSec?: number;
}

export interface PlaySfxOptions {
  theme: ThemeName;
  /** Start this many ms from now (scheduled on the audio clock). */
  delayMs?: number;
  /** countdownTick: beats left. */
  step?: number;
}

/** What the director drives (implemented by AudioEngine; faked in tests). */
export interface AudioEngineLike {
  playMusic(track: MusicTrackId, options: PlayMusicOptions): void;
  /** Fades the current track to silence, keeping its place (resumeMusic continues it). */
  pauseMusic(fadeSec?: number): void;
  resumeMusic(fadeSec?: number): void;
  stopMusic(fadeSec?: number): void;
  /** Extra tension for the current track starting `delayMs` from now (null = none). */
  setTension(delayMs: number | null): void;
  playSfx(id: SfxId, options: PlaySfxOptions): void;
  /** Cancels effects scheduled for later that have not started yet. */
  cancelSfx(): void;
  /** Fades out music and every effect. */
  stopAll(fadeSec?: number): void;
}

/** Bus levels: music sits well under the effects. */
export const MIX = { music: 0.34, sfx: 0.8, trim: 0.9 } as const;

export const DEFAULT_FADE_OUT_SEC = 0.6;

/** Fade-in per track (the podium fanfare starts almost at once, after the old track is nearly gone). */
export const TRACK_FADE_IN_SEC: Record<MusicTrackId, number> = {
  lobby: 0.8,
  question: 0.35,
  leaderboard: 0.5,
  podium: 0.08,
};

/** Slider position (0–1) → gain, with a perceptual (squared) curve. */
export function volumeToGain(volume: number): number {
  if (!Number.isFinite(volume) || volume <= 0) return 0;
  const v = Math.min(1, volume);
  return v * v;
}

export interface CrossfadePlan {
  outStart: number;
  outEnd: number;
  inStart: number;
  inEnd: number;
}

/**
 * Times for a crossfade at audio time `now`. Guarantees inStart ≥ outStart and inEnd ≥ outEnd, which
 * with linear ramps keeps outGain + inGain ≤ 1 at every instant (never both at full volume).
 */
export function planCrossfade(now: number, opts: { fadeOutSec: number; fadeInSec: number; hasOutgoing: boolean; leadSec?: number }): CrossfadePlan {
  const lead = opts.leadSec ?? 0.05;
  const fadeIn = Math.max(0.01, opts.fadeInSec);
  if (!opts.hasOutgoing) return { outStart: now, outEnd: now, inStart: now + lead, inEnd: now + lead + fadeIn };
  const outEnd = now + Math.max(0.01, opts.fadeOutSec);
  const inStart = Math.max(now + lead, outEnd - fadeIn);
  return { outStart: now, outEnd, inStart, inEnd: inStart + fadeIn };
}

/** Linear gains of both sides of a plan at time t (outFrom = the old track's level when it began). */
export function crossfadeGains(plan: CrossfadePlan, t: number, outFrom = 1): { out: number; in: number } {
  const lerp = (a: number, b: number) => (b <= a ? (t >= b ? 1 : 0) : Math.min(1, Math.max(0, (t - a) / (b - a))));
  return { out: outFrom * (1 - lerp(plan.outStart, plan.outEnd)), in: lerp(plan.inStart, plan.inEnd) };
}

export interface EngineTimers extends SequencerTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const defaultTimers: EngineTimers = {
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

type AudioContextCtor = new (options?: AudioContextOptions) => AudioContext;

function audioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined' || !window) return null;
  const w = window as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

export function isWebAudioSupported(): boolean {
  return audioContextCtor() !== null;
}

function defaultCreateContext(): AudioContext | null {
  const Ctor = audioContextCtor();
  if (!Ctor) return null;
  try {
    return new Ctor({ latencyHint: 'interactive' });
  } catch {
    return null;
  }
}

async function defaultFetch(url: string): Promise<ArrayBuffer> {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = res.headers.get('content-type') ?? '';
  // A missing file comes back as the SPA's index.html; don't even try to decode that.
  if (type.includes('text/html')) throw new Error('not an audio file');
  return res.arrayBuffer();
}

// ---------------------------------------------------------------------------
// Music voices
// ---------------------------------------------------------------------------

interface MusicVoice {
  readonly track: MusicTrackId;
  /** 0–1 fade gain (crossfades / pause). */
  readonly fade: GainNode;
  start(at: number): void;
  /** Keep playing until audio time `at` (end of its fade-out), then stop. */
  stop(at: number): void;
  /** Stop right now (engine disposal). */
  halt(): void;
  pause(): void;
  resume(at: number): void;
  setTension(at: number | null): void;
}

class SynthVoice implements MusicVoice {
  readonly track: MusicTrackId;
  readonly fade: GainNode;
  private readonly ctx: AudioContext;
  private readonly def: TrackDefinition;
  private readonly target: VoiceTarget;
  private readonly timers: EngineTimers;
  private seq: Sequencer | null = null;
  private tensionAt: number | null = null;

  constructor(ctx: AudioContext, bus: AudioNode, noise: AudioBuffer, track: MusicTrackId, def: TrackDefinition, timers: EngineTimers) {
    this.ctx = ctx;
    this.track = track;
    this.def = def;
    this.timers = timers;
    this.fade = ctx.createGain();
    this.fade.gain.value = 0;
    this.fade.connect(bus);
    const level = ctx.createGain();
    level.gain.value = def.gain ?? 1;
    level.connect(this.fade);
    this.target = { ctx, out: level, noise };
  }

  /** Step 0 lands exactly at `at` (when the fade-in begins), so the opening is never swallowed. */
  start(at: number): void {
    if (this.seq) return;
    const target = this.target;
    this.seq = new Sequencer({
      def: this.def,
      now: () => this.ctx.currentTime,
      startTime: at,
      timers: this.timers,
      play: (voice, hit, time, stepDur) => {
        const shift = voice.transpose ?? 0;
        const notes = shift ? hit.notes.map((n) => n + shift) : hit.notes;
        const vel = hit.vel * (voice.gain ?? 1);
        playNotes(target, voice.inst, time, notes, vel, hit.len * stepDur);
        if (hit.roll) playNotes(target, voice.inst, time + stepDur / 2, notes, vel * 0.85, (hit.len * stepDur) / 2);
      },
    });
    this.seq.setTension(this.tensionAt);
    this.seq.start();
  }
  stop(at: number): void {
    this.seq?.stopAt(at);
  }
  halt(): void {
    this.seq?.stop();
  }
  pause(): void {
    this.seq?.pause();
  }
  resume(at: number): void {
    this.seq?.resume(at);
  }
  setTension(at: number | null): void {
    this.tensionAt = at;
    this.seq?.setTension(at);
  }
}

class FileVoice implements MusicVoice {
  readonly track: MusicTrackId;
  readonly fade: GainNode;
  private readonly ctx: AudioContext;
  private readonly level: GainNode;
  private readonly buffer: AudioBuffer;
  private readonly loop: boolean;
  private source: AudioBufferSourceNode | null = null;
  private startedAt = 0;
  private offset = 0;
  private paused = false;
  private stopped = false;

  constructor(ctx: AudioContext, bus: AudioNode, track: MusicTrackId, buffer: AudioBuffer, file: ResolvedAudioFile) {
    this.ctx = ctx;
    this.track = track;
    this.buffer = buffer;
    this.loop = file.loop;
    this.fade = ctx.createGain();
    this.fade.gain.value = 0;
    this.fade.connect(bus);
    this.level = ctx.createGain();
    this.level.gain.value = file.gain;
    this.level.connect(this.fade);
  }

  private play(at: number, offset: number): void {
    const s = this.ctx.createBufferSource();
    s.buffer = this.buffer;
    s.loop = this.loop;
    s.connect(this.level);
    s.start(at, offset);
    this.source = s;
    this.startedAt = at - offset;
  }

  start(at: number): void {
    this.play(at, 0);
  }
  stop(at: number): void {
    this.stopped = true;
    try {
      this.source?.stop(at);
    } catch {
      /* already stopped */
    }
  }
  halt(): void {
    this.stop(0);
  }
  pause(): void {
    if (this.paused || this.stopped || !this.source) return;
    const played = Math.max(0, this.ctx.currentTime - this.startedAt);
    const len = this.buffer.duration || 1;
    this.offset = this.loop ? played % len : Math.min(played, len);
    try {
      this.source.stop();
    } catch {
      /* ignore */
    }
    this.source = null;
    this.paused = true;
  }
  resume(at: number): void {
    if (!this.paused || this.stopped) return;
    this.paused = false;
    if (!this.loop && this.offset >= (this.buffer.duration || 0)) return;
    this.play(at, this.offset);
  }
  setTension(): void {
    /* a recording can't change its arrangement */
  }
}

interface ActiveSfx {
  start: number;
  end: number;
  out: GainNode;
  sources: AudioScheduledSourceNode[];
}

export interface AudioEngineOptions {
  manifest?: AudioManifest;
  /** Defaults to `new AudioContext()` (injectable for tests). */
  createContext?: () => AudioContext | null;
  /** Fetches a manifest file (default: same-origin fetch). */
  fetchArrayBuffer?: (url: string) => Promise<ArrayBuffer>;
  timers?: EngineTimers;
  /** Initial volume 0–1. */
  volume?: number;
}

export interface EngineSnapshot {
  music: { track: MusicTrackId; fade: GainNode; paused: boolean } | null;
  fading: Array<{ track: MusicTrackId; fade: GainNode }>;
  sfx: number;
}

export class AudioEngine implements AudioEngineLike {
  private readonly manifest: AudioManifest;
  private readonly createContext: () => AudioContext | null;
  private readonly fetchArrayBuffer: (url: string) => Promise<ArrayBuffer>;
  private readonly timers: EngineTimers;
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private musicBus: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private music: MusicVoice | null = null;
  private musicPaused = false;
  private pauseTimer: unknown = null;
  private readonly fading = new Set<MusicVoice>();
  private sfx: ActiveSfx[] = [];
  private volume: number;
  private currentState: EngineState = 'idle';
  private readonly listeners = new Set<() => void>();
  private readonly decoded = new Map<string, AudioBuffer>();
  private readonly failed = new Set<string>();
  private readonly loads = new Map<string, Promise<AudioBuffer | null>>();
  private musicRequest = 0;
  private readonly pendingTimeouts = new Set<unknown>();

  constructor(options: AudioEngineOptions = {}) {
    this.manifest = options.manifest ?? AUDIO_MANIFEST;
    this.createContext = options.createContext ?? defaultCreateContext;
    this.fetchArrayBuffer = options.fetchArrayBuffer ?? defaultFetch;
    this.timers = options.timers ?? defaultTimers;
    this.volume = typeof options.volume === 'number' ? Math.min(1, Math.max(0, options.volume)) : 0.6;
  }

  // ------------------------------------------------------------------ state

  get state(): EngineState {
    return this.currentState;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private setState(next: EngineState): void {
    if (next === this.currentState) return;
    this.currentState = next;
    for (const l of [...this.listeners]) l();
  }

  private syncState(): void {
    if (this.currentState === 'closed' || !this.ctx) return;
    const s = this.ctx.state as string;
    this.setState(s === 'running' ? 'running' : s === 'closed' ? 'closed' : 'suspended');
  }

  /** Creates / resumes the AudioContext. Call it from a user gesture (click, key press, tap). */
  unlock(): void {
    if (this.currentState === 'closed' || this.currentState === 'unsupported') return;
    if (!this.ctx) {
      let ctx: AudioContext | null = null;
      try {
        ctx = this.createContext();
      } catch {
        ctx = null;
      }
      if (!ctx) {
        this.setState('unsupported');
        return;
      }
      this.ctx = ctx;
      this.buildGraph(ctx);
      ctx.onstatechange = () => this.syncState();
      this.preload();
    }
    const ctx = this.ctx;
    if (ctx.state !== 'running') {
      try {
        const p = ctx.resume() as Promise<void> | undefined;
        if (p && typeof p.then === 'function') p.then(() => this.syncState(), () => this.syncState());
      } catch {
        /* stays suspended; the next gesture tries again */
      }
      this.primeOutput(ctx);
    }
    this.syncState();
  }

  setVolume(volume: number): void {
    this.volume = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : this.volume;
    if (this.master && this.ctx) {
      const p = this.master.gain;
      const now = this.ctx.currentTime;
      const from = p.value;
      p.cancelScheduledValues(now);
      p.setValueAtTime(from, now);
      p.linearRampToValueAtTime(volumeToGain(this.volume), now + 0.08);
    }
  }

  /** For tests / debugging. */
  inspect(): EngineSnapshot {
    return {
      music: this.music ? { track: this.music.track, fade: this.music.fade, paused: this.musicPaused } : null,
      fading: [...this.fading].map((v) => ({ track: v.track, fade: v.fade })),
      sfx: this.sfx.length,
    };
  }

  get context(): AudioContext | null {
    return this.ctx;
  }

  private buildGraph(ctx: AudioContext): void {
    const musicBus = ctx.createGain();
    musicBus.gain.value = MIX.music;
    const sfxBus = ctx.createGain();
    sfxBus.gain.value = MIX.sfx;
    const trim = ctx.createGain();
    trim.gain.value = MIX.trim;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.knee.value = 12;
    comp.ratio.value = 3;
    comp.attack.value = 0.006;
    comp.release.value = 0.25;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -4;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.001;
    limiter.release.value = 0.12;
    const master = ctx.createGain();
    master.gain.value = volumeToGain(this.volume);
    musicBus.connect(trim);
    sfxBus.connect(trim);
    trim.connect(comp);
    comp.connect(limiter);
    limiter.connect(master);
    master.connect(ctx.destination);
    this.musicBus = musicBus;
    this.sfxBus = sfxBus;
    this.master = master;
    this.noise = createNoiseBuffer(ctx);
  }

  /** iOS Safari only unlocks output once something starts inside the gesture: a 1-sample silence. */
  private primeOutput(ctx: AudioContext): void {
    try {
      const buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
      const s = ctx.createBufferSource();
      s.buffer = buffer;
      s.connect(ctx.destination);
      s.start(0);
    } catch {
      /* ignore */
    }
  }

  /** Context usable for new sounds. */
  private running(): AudioContext | null {
    return this.currentState === 'running' && this.ctx && this.musicBus ? this.ctx : null;
  }

  /** Context usable for fades / stops (also while suspended). */
  private ready(): AudioContext | null {
    return this.currentState !== 'closed' && this.ctx && this.musicBus ? this.ctx : null;
  }

  private later(fn: () => void, ms: number): void {
    const handle = this.timers.setTimeout(() => {
      this.pendingTimeouts.delete(handle);
      fn();
    }, Math.max(0, ms));
    this.pendingTimeouts.add(handle);
  }

  // ------------------------------------------------------------------ files

  private preload(): void {
    for (const url of manifestUrls(this.manifest)) void this.loadFile(url);
  }

  private loadFile(url: string): Promise<AudioBuffer | null> {
    const ready = this.decoded.get(url);
    if (ready) return Promise.resolve(ready);
    if (this.failed.has(url) || !this.ctx) return Promise.resolve(null);
    let p = this.loads.get(url);
    if (!p) {
      const ctx = this.ctx;
      p = this.fetchArrayBuffer(url)
        .then((data) => ctx.decodeAudioData(data))
        .then(
          (buffer) => {
            this.decoded.set(url, buffer);
            return buffer;
          },
          () => {
            this.failed.add(url);
            return null;
          },
        );
      this.loads.set(url, p);
    }
    return p;
  }

  // ------------------------------------------------------------------ music

  playMusic(track: MusicTrackId, options: PlayMusicOptions): void {
    const ctx = this.running();
    if (!ctx || !this.musicBus || !this.noise) return;
    const request = ++this.musicRequest;
    const fadeIn = options.fadeInSec ?? TRACK_FADE_IN_SEC[track];
    const fadeOut = options.fadeOutSec ?? DEFAULT_FADE_OUT_SEC;
    const file = resolveAudioFile(track, options.theme, this.manifest);
    if (file && !this.failed.has(file.url)) {
      const buffer = this.decoded.get(file.url);
      if (buffer) {
        this.startVoice(new FileVoice(ctx, this.musicBus, track, buffer, file), fadeIn, fadeOut);
        return;
      }
      // Still downloading: fade the old track now, start this one when it's ready (or the synth if it fails).
      this.fadeOutCurrent(fadeOut);
      void this.loadFile(file.url).then((loaded) => {
        const live = this.running();
        if (request !== this.musicRequest || !live || !this.musicBus) return;
        this.startVoice(loaded ? new FileVoice(live, this.musicBus, track, loaded, file) : this.synthVoice(track, options.theme), fadeIn, fadeOut);
      });
      return;
    }
    this.startVoice(this.synthVoice(track, options.theme), fadeIn, fadeOut);
  }

  private synthVoice(track: MusicTrackId, theme: ThemeName): MusicVoice {
    return new SynthVoice(this.ctx as AudioContext, this.musicBus as GainNode, this.noise as AudioBuffer, track, synthTrack(track, theme), this.timers);
  }

  private startVoice(voice: MusicVoice, fadeIn: number, fadeOut: number): void {
    const ctx = this.ctx as AudioContext;
    const now = ctx.currentTime;
    const old = this.music;
    const oldAudible = !!old && !this.musicPaused;
    this.clearPauseTimer();
    const plan = planCrossfade(now, { fadeOutSec: fadeOut, fadeInSec: fadeIn, hasOutgoing: oldAudible });
    if (old) this.fadeOutVoice(old, now, oldAudible ? plan.outEnd : now + 0.02);
    const p = voice.fade.gain;
    p.cancelScheduledValues(now);
    p.setValueAtTime(0, now);
    p.setValueAtTime(0, plan.inStart);
    p.linearRampToValueAtTime(1, plan.inEnd);
    voice.start(plan.inStart);
    this.music = voice;
    this.musicPaused = false;
  }

  private fadeOutVoice(voice: MusicVoice, now: number, end: number): void {
    const p = voice.fade.gain;
    const from = p.value;
    p.cancelScheduledValues(now);
    p.setValueAtTime(from, now);
    p.linearRampToValueAtTime(0, end);
    voice.stop(end + 0.05);
    this.fading.add(voice);
    this.later(() => {
      this.fading.delete(voice);
      try {
        voice.fade.disconnect();
      } catch {
        /* ignore */
      }
    }, (end - now) * 1000 + 400);
  }

  private fadeOutCurrent(fadeSec: number): void {
    const ctx = this.ready();
    const v = this.music;
    this.clearPauseTimer();
    this.music = null;
    this.musicPaused = false;
    if (!ctx || !v) return;
    const now = ctx.currentTime;
    this.fadeOutVoice(v, now, now + Math.max(0.01, fadeSec));
  }

  private clearPauseTimer(): void {
    if (this.pauseTimer !== null) {
      this.timers.clearTimeout(this.pauseTimer);
      this.pendingTimeouts.delete(this.pauseTimer);
      this.pauseTimer = null;
    }
  }

  pauseMusic(fadeSec = 0.5): void {
    const ctx = this.ready();
    const v = this.music;
    if (!v) this.musicRequest++; // a file still downloading must not start during the pause
    if (!ctx || !v || this.musicPaused) return;
    this.musicPaused = true;
    const now = ctx.currentTime;
    const p = v.fade.gain;
    const from = p.value;
    p.cancelScheduledValues(now);
    p.setValueAtTime(from, now);
    p.linearRampToValueAtTime(0, now + Math.max(0.01, fadeSec));
    const handle = this.timers.setTimeout(() => {
      this.pendingTimeouts.delete(handle);
      if (this.pauseTimer !== handle) return;
      this.pauseTimer = null;
      if (this.music === v && this.musicPaused) v.pause();
    }, fadeSec * 1000 + 60);
    this.pendingTimeouts.add(handle);
    this.pauseTimer = handle;
  }

  resumeMusic(fadeSec = 0.6): void {
    const ctx = this.running();
    const v = this.music;
    if (!ctx || !v || !this.musicPaused) return;
    this.musicPaused = false;
    const now = ctx.currentTime;
    const start = now + 0.05;
    if (this.pauseTimer !== null) this.clearPauseTimer(); // the fade hadn't finished: it never stopped
    else v.resume(start);
    const p = v.fade.gain;
    const from = p.value;
    p.cancelScheduledValues(now);
    p.setValueAtTime(from, now);
    p.setValueAtTime(from, start);
    p.linearRampToValueAtTime(1, start + Math.max(0.01, fadeSec));
  }

  stopMusic(fadeSec = DEFAULT_FADE_OUT_SEC): void {
    this.musicRequest++;
    this.fadeOutCurrent(fadeSec);
  }

  setTension(delayMs: number | null): void {
    const ctx = this.ready();
    if (!ctx || !this.music) return;
    this.music.setTension(delayMs === null ? null : ctx.currentTime + Math.max(0, delayMs) / 1000);
  }

  // ------------------------------------------------------------------ effects

  playSfx(id: SfxId, options: PlaySfxOptions): void {
    const ctx = this.running();
    if (!ctx || !this.sfxBus || !this.noise) return;
    this.pruneSfx(ctx.currentTime);
    const when = ctx.currentTime + 0.01 + Math.max(0, options.delayMs ?? 0) / 1000;
    const out = ctx.createGain();
    out.gain.value = 1;
    out.connect(this.sfxBus);
    const file = resolveAudioFile(id, options.theme, this.manifest);
    const buffer = file ? this.decoded.get(file.url) : undefined;
    let sources: AudioScheduledSourceNode[];
    let duration: number;
    if (file && buffer) {
      out.gain.value = file.gain;
      const s = ctx.createBufferSource();
      s.buffer = buffer;
      s.connect(out);
      s.start(when);
      sources = [s];
      duration = buffer.duration;
    } else {
      ({ sources, duration } = SYNTH_SFX[id]({ ctx, out, noise: this.noise }, when, { theme: options.theme, step: options.step }));
    }
    this.sfx.push({ start: when, end: when + duration, out, sources });
  }

  cancelSfx(): void {
    const ctx = this.ready();
    if (!ctx) return;
    const now = ctx.currentTime;
    this.sfx = this.sfx.filter((e) => {
      if (e.start > now + 0.005) {
        this.killSfx(e);
        return false;
      }
      return true;
    });
  }

  private killSfx(e: ActiveSfx): void {
    for (const s of e.sources) {
      try {
        s.stop(0);
      } catch {
        /* not started / already stopped */
      }
    }
    try {
      e.out.disconnect();
    } catch {
      /* ignore */
    }
  }

  private pruneSfx(now: number): void {
    this.sfx = this.sfx.filter((e) => {
      if (e.end < now - 0.5) {
        try {
          e.out.disconnect();
        } catch {
          /* ignore */
        }
        return false;
      }
      return true;
    });
  }

  stopAll(fadeSec = 0.3): void {
    this.stopMusic(fadeSec);
    const ctx = this.ready();
    if (!ctx) {
      this.sfx = [];
      return;
    }
    const now = ctx.currentTime;
    const fade = Math.max(0.01, fadeSec);
    for (const e of this.sfx) {
      if (e.start > now + 0.005) {
        this.killSfx(e);
        continue;
      }
      const p = e.out.gain;
      const from = p.value;
      p.cancelScheduledValues(now);
      p.setValueAtTime(from, now);
      p.linearRampToValueAtTime(0, now + fade);
      this.later(() => this.killSfx(e), fade * 1000 + 50);
    }
    this.sfx = [];
  }

  /** Stops everything and closes the AudioContext (the engine can't be used again). */
  dispose(): void {
    if (this.currentState === 'closed') return;
    this.stopAll(0.05);
    this.clearPauseTimer();
    const ctx = this.ctx;
    this.setState('closed');
    this.listeners.clear();
    for (const h of this.pendingTimeouts) this.timers.clearTimeout(h);
    this.pendingTimeouts.clear();
    for (const v of this.fading) v.halt();
    this.fading.clear();
    this.music = null;
    if (ctx) {
      ctx.onstatechange = null;
      // Let the short fade finish, then release the audio device.
      this.timers.setTimeout(() => {
        try {
          void ctx.close().catch(() => {});
        } catch {
          /* ignore */
        }
      }, 120);
    }
  }
}
