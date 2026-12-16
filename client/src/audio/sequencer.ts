/**
 * Step sequencer for the synth music: track definitions, a tiny pattern notation, the scheduling
 * math (pure functions, unit-tested) and a look-ahead scheduler.
 *
 * Look-ahead scheduling ("A Tale of Two Clocks"): a coarse JS timer (every 25 ms) asks which steps
 * start before audioClock + 150 ms and schedules their notes on the AudioContext clock, which is
 * sample-accurate. Timer jitter therefore never shifts the beat; if the timer stalls (busy or
 * throttled tab) the clock is re-anchored instead of firing a burst of late notes.
 *
 * Pattern notation (one character / token per step; spaces and '|' are only for readability):
 *   rhythm('X.x.o.r.')       X accent · x normal · o soft · r roll (two hits in the step) · . rest
 *   melody('C4 - E4 . G4+B4 .')  note names (C4 = middle C, sharps '#', flats 'b'), chords with '+',
 *                            '-' holds the previous note one more step, '.' rest, suffix '!' accent / '?' soft
 */
import type { InstrumentId } from './synth.ts';

export interface Hit {
  /** 0–1 */
  vel: number;
  /** MIDI note numbers (empty for unpitched drums). */
  notes: number[];
  /** Length in steps. */
  len: number;
  /** Two hits within the step (drum roll). */
  roll?: boolean;
}

export type Pattern = ReadonlyArray<Hit | null>;

export interface Voice {
  inst: InstrumentId;
  /** Repeats when shorter than the section. */
  pattern: Pattern;
  /** Level multiplier (default 1). */
  gain?: number;
  /** Semitones added to every note (default 0). */
  transpose?: number;
}

export interface Section {
  steps: number;
  voices: Voice[];
}

/** One synth track: played as intro (once) → loop (`loops` times, or forever) → tail (once) → end. */
export interface TrackDefinition {
  id: string;
  bpm: number;
  /** Steps per beat (4 = sixteenth notes). */
  stepsPerBeat?: number;
  /** 0–0.4: delays every odd step by this fraction of a step (shuffle feel). */
  swing?: number;
  /** Overall level 0–1 (default 1). */
  gain?: number;
  intro?: Section;
  loop: Section;
  /** Loop repetitions before the tail; undefined = loop until stopped. */
  loops?: number;
  tail?: Section;
  /** Replaces `loop` while tension is on (question track: the last seconds). */
  tension?: Section;
}

// ---------------------------------------------------------------------------
// Notation
// ---------------------------------------------------------------------------

const NOTE_OFFSETS: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };

/** 'C4' → 60, 'A4' → 69, 'F#3' → 54, 'Bb2' → 46. Throws on anything else (catches typos in tracks). */
export function noteToMidi(name: string): number {
  const m = /^([A-Ga-g])([#b]?)(-?\d)$/.exec(name.trim());
  if (!m) throw new Error(`Bad note name: "${name}"`);
  const accidental = m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0;
  return (Number(m[3]) + 1) * 12 + NOTE_OFFSETS[m[1].toLowerCase()] + accidental;
}

export function midiToFreq(note: number): number {
  return 440 * Math.pow(2, (note - 69) / 12);
}

function compact(src: string): string {
  return src.replace(/[\s|]/g, '');
}

/** Drum rhythm: 'X.x.o.r.' (see the header). */
export function rhythm(src: string, note?: string): Pattern {
  const notes = note ? [noteToMidi(note)] : [];
  return [...compact(src)].map((ch) => {
    switch (ch) {
      case 'X':
        return { vel: 1, notes, len: 1 };
      case 'x':
        return { vel: 0.75, notes, len: 1 };
      case 'o':
        return { vel: 0.45, notes, len: 1 };
      case 'r':
        return { vel: 0.6, notes, len: 1, roll: true };
      case '.':
        return null;
      default:
        throw new Error(`Bad rhythm character "${ch}" in "${src}"`);
    }
  });
}

/** Melody / chords: 'C4 - E4 . G4+B4! .' (see the header). */
export function melody(src: string): Pattern {
  const tokens = src.split(/[\s|]+/).filter(Boolean);
  const out: Array<Hit | null> = [];
  let last: Hit | null = null;
  for (const token of tokens) {
    if (token === '.') {
      out.push(null);
      last = null;
    } else if (token === '-') {
      if (last) last.len += 1;
      out.push(null);
    } else {
      let vel = 0.8;
      let body = token;
      if (body.endsWith('!')) {
        vel = 1;
        body = body.slice(0, -1);
      } else if (body.endsWith('?')) {
        vel = 0.5;
        body = body.slice(0, -1);
      }
      const hit: Hit = { vel, notes: body.split('+').map(noteToMidi), len: 1 };
      out.push(hit);
      last = hit;
    }
  }
  return out;
}

/** Concatenates patterns (e.g. bars written separately). */
export function seq(...patterns: Pattern[]): Pattern {
  return patterns.flat();
}

/** Repeats a pattern n times. */
export function times(n: number, pattern: Pattern): Pattern {
  return Array.from({ length: n }, () => pattern).flat();
}

// ---------------------------------------------------------------------------
// Scheduling math (pure)
// ---------------------------------------------------------------------------

export function stepDurationSec(bpm: number, stepsPerBeat = 4): number {
  return 60 / bpm / stepsPerBeat;
}

export function swingOffsetSec(step: number, stepDur: number, swing = 0): number {
  return step % 2 === 1 ? stepDur * swing : 0;
}

/** Where the step grid is pinned to the audio clock: `anchorStep` starts at `anchorTime`. */
export interface StepClock {
  anchorTime: number;
  anchorStep: number;
  stepDur: number;
  swing: number;
}

export function stepTime(clock: StepClock, step: number): number {
  return clock.anchorTime + (step - clock.anchorStep) * clock.stepDur + swingOffsetSec(step, clock.stepDur, clock.swing);
}

/** Steps from `nextStep` on whose start is before `windowEnd` (at most `max`). */
export function dueSteps(clock: StepClock, nextStep: number, windowEnd: number, max = 64): number[] {
  const out: number[] = [];
  for (let s = nextStep; out.length < max && stepTime(clock, s) < windowEnd; s++) out.push(s);
  return out;
}

/**
 * If `nextStep` should already have started more than `toleranceSec` ago (the timer stalled),
 * re-anchor so it starts `leadSec` from now instead of firing every missed step at once.
 */
export function resyncIfLate(clock: StepClock, nextStep: number, now: number, toleranceSec = 0.05, leadSec = 0.02): StepClock {
  if (stepTime(clock, nextStep) >= now - toleranceSec) return clock;
  return { ...clock, anchorStep: nextStep, anchorTime: now + leadSec };
}

export interface TrackPosition {
  part: 'intro' | 'loop' | 'tail';
  section: Section;
  /** Step within the section. */
  local: number;
  /** Completed loop repetitions. */
  loopIndex: number;
}

/** Which section / step a global step falls on, or null once the track has ended. */
export function trackPosition(def: TrackDefinition, step: number, tension = false): TrackPosition | null {
  if (step < 0) return null;
  let s = step;
  if (def.intro) {
    if (s < def.intro.steps) return { part: 'intro', section: def.intro, local: s, loopIndex: 0 };
    s -= def.intro.steps;
  }
  const loopLen = def.loop.steps;
  if (def.loops === undefined || s < def.loops * loopLen) {
    const section = tension && def.tension ? def.tension : def.loop;
    return { part: 'loop', section, local: (s % loopLen) % section.steps, loopIndex: Math.floor(s / loopLen) };
  }
  s -= def.loops * loopLen;
  if (def.tail && s < def.tail.steps) return { part: 'tail', section: def.tail, local: s, loopIndex: def.loops };
  return null;
}

/** Total steps, or Infinity for a track that loops until stopped. */
export function trackLengthSteps(def: TrackDefinition): number {
  if (def.loops === undefined) return Infinity;
  return (def.intro?.steps ?? 0) + def.loops * def.loop.steps + (def.tail?.steps ?? 0);
}

export interface StepEvent {
  voice: Voice;
  hit: Hit;
}

export function eventsAt(section: Section, local: number): StepEvent[] {
  const out: StepEvent[] = [];
  for (const voice of section.voices) {
    if (!voice.pattern.length) continue;
    const hit = voice.pattern[local % voice.pattern.length];
    if (hit) out.push({ voice, hit });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Scheduler
// ---------------------------------------------------------------------------

export interface SequencerTimers {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

const defaultTimers: SequencerTimers = {
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
};

export interface SequencerOptions {
  def: TrackDefinition;
  /** Audio clock in seconds (AudioContext.currentTime). */
  now: () => number;
  /** Audio time of step 0. */
  startTime: number;
  /** Schedules one hit of one voice at `time` (seconds, audio clock). */
  play: (voice: Voice, hit: Hit, time: number, stepDur: number) => void;
  /** Called once when a finite track has played its last step (`endTime` = when it ends). */
  onEnd?: (endTime: number) => void;
  lookaheadSec?: number;
  intervalMs?: number;
  timers?: SequencerTimers;
}

export class Sequencer {
  private readonly opts: SequencerOptions;
  private readonly timers: SequencerTimers;
  private clock: StepClock;
  private next = 0;
  private timer: unknown = null;
  private tensionAt: number | null = null;
  private stopTime = Infinity;
  private ended = false;
  private paused = false;

  constructor(opts: SequencerOptions) {
    this.opts = opts;
    this.timers = opts.timers ?? defaultTimers;
    this.clock = {
      anchorTime: opts.startTime,
      anchorStep: 0,
      stepDur: stepDurationSec(opts.def.bpm, opts.def.stepsPerBeat ?? 4),
      swing: opts.def.swing ?? 0,
    };
  }

  get nextStep(): number {
    return this.next;
  }

  get isEnded(): boolean {
    return this.ended;
  }

  get stepDur(): number {
    return this.clock.stepDur;
  }

  start(): void {
    if (this.ended || this.timer !== null) return;
    this.tick();
    if (!this.ended) this.timer = this.timers.setInterval(() => this.tick(), this.opts.intervalMs ?? 25);
  }

  /** Schedules everything due in the look-ahead window (public for tests). */
  tick(): void {
    if (this.ended || this.paused) return;
    const now = this.opts.now();
    this.clock = resyncIfLate(this.clock, this.next, now);
    const windowEnd = now + (this.opts.lookaheadSec ?? 0.15);
    for (const step of dueSteps(this.clock, this.next, windowEnd)) {
      const t = stepTime(this.clock, step);
      if (t >= this.stopTime) {
        this.stop();
        return;
      }
      const pos =trackPosition(this.opts.def, step, this.tensionAt !== null && t >= this.tensionAt - 1e-6);
      if (!pos) {
        this.ended = true;
        this.clearTimer();
        this.opts.onEnd?.(t);
        return;
      }
      for (const { voice, hit } of eventsAt(pos.section, pos.local)) this.opts.play(voice, hit, t, this.clock.stepDur);
      this.next = step + 1;
    }
  }

  /** From audio time `at` on, play the tension section (null = never). */
  setTension(at: number | null): void {
    this.tensionAt = at;
  }

  /** Stops scheduling; resume() continues from the same step. */
  pause(): void {
    this.paused = true;
    this.clearTimer();
  }

  resume(at: number): void {
    if (this.ended || !this.paused) return;
    this.paused = false;
    this.clock = { ...this.clock, anchorStep: this.next, anchorTime: at };
    this.start();
  }

  /** Keeps playing until audio time `time` (e.g. the end of a fade-out), then stops. */
  stopAt(time: number): void {
    this.stopTime = Math.min(this.stopTime, time);
    if (this.paused) this.stop();
  }

  /** Stops scheduling now (notes already scheduled still sound). */
  stop(): void {
    this.ended = true;
    this.clearTimer();
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      this.timers.clearInterval(this.timer);
      this.timer = null;
    }
  }
}
