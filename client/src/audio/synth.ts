/**
 * Synth instruments for Rally's original music and effects, built from Web Audio primitives
 * (oscillators, a shared white-noise buffer, biquad filters and gain envelopes). Each instrument
 * schedules one note at an audio-clock time into `out` and returns the source nodes it started, so
 * a scheduled effect can be cancelled before it sounds.
 *
 * Levels are deliberately modest: the engine's buses and master limiter set the final loudness.
 * The Christmas timbres are 'sleigh' (sleigh-bell shaker), 'bell' (tubular / church bell) and
 * 'celesta' (music-box glockenspiel).
 */
import { midiToFreq } from './sequencer.ts';

export const INSTRUMENT_IDS = [
  'kick',
  'snare',
  'clap',
  'hat',
  'openhat',
  'shaker',
  'sleigh',
  'tick',
  'woodblock',
  'tom',
  'timpani',
  'crash',
  'bass',
  'pluck',
  'lead',
  'brass',
  'pad',
  'bell',
  'celesta',
  'buzz',
  'gong',
] as const;
export type InstrumentId = (typeof INSTRUMENT_IDS)[number];

export interface VoiceTarget {
  ctx: BaseAudioContext;
  out: AudioNode;
  /** ≥ 1 s of white noise (see createNoiseBuffer). */
  noise: AudioBuffer;
}

export interface NoteSpec {
  /** MIDI note; ignored by unpitched drums (NaN = instrument default). */
  note: number;
  /** 0–1 */
  vel: number;
  /** Seconds the note is held (sustaining instruments). */
  dur: number;
}

export type Instrument = (v: VoiceTarget, time: number, spec: NoteSpec) => AudioScheduledSourceNode[];

const SILENT = 0.0001;

export function createNoiseBuffer(ctx: BaseAudioContext, seconds = 1.5): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  // Deterministic LCG noise: identical every session, no Math.random dependency.
  let seed = 0x2f6b3a1d;
  for (let i = 0; i < length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    data[i] = (seed / 0xffffffff) * 2 - 1;
  }
  return buffer;
}

function freqOf(spec: NoteSpec, fallback: number): number {
  return Number.isFinite(spec.note) && spec.note > 0 ? midiToFreq(spec.note) : fallback;
}

function gain(v: VoiceTarget, to: AudioNode = v.out): GainNode {
  const g = v.ctx.createGain();
  g.gain.value = 0;
  g.connect(to);
  return g;
}

/** Percussive envelope: fast attack, exponential decay. */
function perc(param: AudioParam, t: number, peak: number, attack: number, decay: number): number {
  param.setValueAtTime(SILENT, t);
  param.linearRampToValueAtTime(Math.max(SILENT, peak), t + attack);
  param.exponentialRampToValueAtTime(SILENT, t + attack + decay);
  param.setValueAtTime(0, t + attack + decay + 0.001);
  return t + attack + decay + 0.01;
}

/** Sustaining envelope: attack, decay to sustain, hold until `dur`, release. Returns the end time. */
function adsr(param: AudioParam, t: number, dur: number, peak: number, attack: number, decay: number, sustain: number, release: number): number {
  const p = Math.max(SILENT, peak);
  const hold = Math.max(t + attack + 0.005, t + dur);
  param.setValueAtTime(SILENT, t);
  param.linearRampToValueAtTime(p, t + attack);
  param.linearRampToValueAtTime(Math.max(SILENT, p * sustain), Math.min(hold, t + attack + decay));
  param.setValueAtTime(Math.max(SILENT, p * sustain), hold);
  param.exponentialRampToValueAtTime(SILENT, hold + release);
  param.setValueAtTime(0, hold + release + 0.001);
  return hold + release + 0.01;
}

function osc(v: VoiceTarget, type: OscillatorType, freq: number, t: number, end: number, to: AudioNode, detuneCents = 0): OscillatorNode {
  const o = v.ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (detuneCents) o.detune.setValueAtTime(detuneCents, t);
  o.connect(to);
  o.start(t);
  o.stop(end);
  return o;
}

function noise(v: VoiceTarget, t: number, end: number, to: AudioNode, offset = 0): AudioBufferSourceNode {
  const s = v.ctx.createBufferSource();
  s.buffer = v.noise;
  s.loop = true;
  s.connect(to);
  const dur = v.noise.duration || 1;
  s.start(t, ((offset % dur) + dur) % dur);
  s.stop(end);
  return s;
}

function filter(v: VoiceTarget, type: BiquadFilterType, freq: number, q: number, to: AudioNode): BiquadFilterNode {
  const f = v.ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  f.connect(to);
  return f;
}

/** Cheap deterministic "random" in [0, 1) from a time, so repeated hits vary slightly. */
function jitter(t: number, salt: number): number {
  const x = Math.sin(t * 12.9898 + salt * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

// ---------------------------------------------------------------------------
// Drums
// ---------------------------------------------------------------------------

const kick: Instrument = (v, t, { vel }) => {
  const g = gain(v);
  const end = perc(g.gain, t, 0.9 * vel, 0.003, 0.32);
  const o = osc(v, 'sine', 150, t, end, g);
  o.frequency.exponentialRampToValueAtTime(44, t + 0.13);
  return [o];
};

const snare: Instrument = (v, t, { vel }) => {
  const g = gain(v);
  const end = perc(g.gain, t, 0.42 * vel, 0.002, 0.17);
  const hp = filter(v, 'highpass', 1400, 0.7, g);
  const body = gain(v);
  const bodyEnd = perc(body.gain, t, 0.28 * vel, 0.002, 0.08);
  return [noise(v, t, end, hp, t * 7), osc(v, 'triangle', 185, t, bodyEnd, body)];
};

const clap: Instrument = (v, t, { vel }) => {
  const g = gain(v);
  const p = g.gain;
  const peak = 0.38 * vel;
  p.setValueAtTime(SILENT, t);
  for (const dt of [0, 0.011, 0.022]) {
    p.linearRampToValueAtTime(peak, t + dt + 0.002);
    p.exponentialRampToValueAtTime(peak * 0.25, t + dt + 0.009);
  }
  p.linearRampToValueAtTime(peak * 0.8, t + 0.035);
  p.exponentialRampToValueAtTime(SILENT, t + 0.17);
  p.setValueAtTime(0, t + 0.171);
  const bp = filter(v, 'bandpass', 1500, 0.9, g);
  return [noise(v, t, t + 0.18, bp, t * 3)];
};

const hat: Instrument = (v, t, { vel }) => {
  const g = gain(v);
  const end = perc(g.gain, t, 0.2 * vel, 0.001, 0.045);
  return [noise(v, t, end, filter(v, 'highpass', 7800, 0.8, g), t * 5)];
};

const openhat: Instrument = (v, t, { vel }) => {
  const g = gain(v);
  const end = perc(g.gain, t, 0.16 * vel, 0.002, 0.24);
  return [noise(v, t, end, filter(v, 'highpass', 7000, 0.8, g), t * 5)];
};

const shaker: Instrument = (v, t, { vel }) => {
  const g = gain(v);
  const end = perc(g.gain, t, 0.15 * vel, 0.014, 0.07);
  return [noise(v, t, end, filter(v, 'bandpass', 6200, 1.3, g), t * 11)];
};

/** Sleigh bells: a bright shaken-noise burst plus a few short inharmonic "jingle" partials. */
const sleigh: Instrument = (v, t, { vel }) => {
  const g = gain(v);
  const end = perc(g.gain, t, 0.13 * vel, 0.006, 0.12);
  const sources: AudioScheduledSourceNode[] = [noise(v, t, end, filter(v, 'highpass', 7600, 0.9, g), t * 13)];
  const bells = gain(v);
  const bellEnd = perc(bells.gain, t + 0.004, 0.035 * vel, 0.002, 0.16);
  for (let i = 0; i < 3; i++) {
    const f = [5150, 6480, 7920][i] * (0.97 + 0.06 * jitter(t, i));
    sources.push(osc(v, 'sine', f, t + 0.004 + i * 0.006, bellEnd, bells));
  }
  return sources;
};

/** Clock-like tick for the question pulse. */
const tick: Instrument = (v, t, spec) => {
  const f = freqOf(spec, 1760);
  const g = gain(v);
  const end = perc(g.gain, t, 0.2 * spec.vel, 0.001, 0.035);
  const bp = filter(v, 'bandpass', f * 1.4, 4, g);
  return [osc(v, 'square', f, t, end, bp), osc(v, 'sine', f * 2, t, end, g)];
};

const woodblock: Instrument = (v, t, spec) => {
  const f = freqOf(spec, 880);
  const g = gain(v);
  const end = perc(g.gain, t, 0.32 * spec.vel, 0.001, 0.07);
  return [osc(v, 'sine', f, t, end, g), osc(v, 'triangle', f * 1.52, t, end, g)];
};

const tom: Instrument = (v, t, spec) => {
  const f = freqOf(spec, 110);
  const g = gain(v);
  const end = perc(g.gain, t, 0.55 * spec.vel, 0.003, 0.3);
  const o = osc(v, 'sine', f * 1.6, t, end, g);
  o.frequency.exponentialRampToValueAtTime(f, t + 0.07);
  return [o];
};

const timpani: Instrument = (v, t, spec) => {
  const f = freqOf(spec, 98);
  const g = gain(v);
  const end = perc(g.gain, t, 0.5 * spec.vel, 0.004, Math.max(0.5, Math.min(1.4, spec.dur + 0.4)));
  const lp = filter(v, 'lowpass', 900, 0.5, g);
  const a = osc(v, 'sine', f * 1.08, t, end, g);
  a.frequency.exponentialRampToValueAtTime(f, t + 0.12);
  const b = osc(v, 'triangle', f * 1.5, t, end, lp);
  const thump = gain(v);
  const thumpEnd = perc(thump.gain, t, 0.2 * spec.vel, 0.002, 0.08);
  return [a, b, noise(v, t, thumpEnd, filter(v, 'lowpass', 600, 0.7, thump), t)];
};

const crash: Instrument = (v, t, { vel, dur }) => {
  const g = gain(v);
  const end = perc(g.gain, t, 0.2 * vel, 0.002, Math.max(0.6, Math.min(2.2, dur + 1)));
  const hp = filter(v, 'highpass', 4200, 0.6, g);
  return [noise(v, t, end, hp, t * 17)];
};

// ---------------------------------------------------------------------------
// Pitched
// ---------------------------------------------------------------------------

const bass: Instrument = (v, t, spec) => {
  const f = freqOf(spec, 55);
  const g = gain(v);
  const end = adsr(g.gain, t, spec.dur * 0.9, 0.3 * spec.vel, 0.006, 0.12, 0.65, 0.07);
  const lp = filter(v, 'lowpass', 1100, 5, g);
  lp.frequency.setValueAtTime(1100, t);
  lp.frequency.exponentialRampToValueAtTime(260, t + 0.18);
  return [osc(v, 'sawtooth', f, t, end, lp), osc(v, 'sine', f / 2, t, end, g)];
};

const pluck: Instrument = (v, t, spec) => {
  const f = freqOf(spec, 440);
  const g = gain(v);
  const end = perc(g.gain, t, 0.15 * spec.vel, 0.003, Math.min(0.45, 0.15 + spec.dur));
  const lp = filter(v, 'lowpass', 2600, 1, g);
  lp.frequency.setValueAtTime(3200, t);
  lp.frequency.exponentialRampToValueAtTime(700, t + 0.25);
  return [osc(v, 'triangle', f, t, end, g), osc(v, 'square', f, t, end, lp, 4)];
};

const lead: Instrument = (v, t, spec) => {
  const f = freqOf(spec, 440);
  const g = gain(v);
  const end = adsr(g.gain, t, spec.dur * 0.92, 0.09 * spec.vel, 0.01, 0.1, 0.7, 0.09);
  const lp = filter(v, 'lowpass', 2600, 1.5, g);
  return [osc(v, 'sawtooth', f, t, end, lp, -6), osc(v, 'sawtooth', f, t, end, lp, 6), osc(v, 'triangle', f * 2, t, end, g)];
};

/** Brass-like swell: detuned saws through a filter that opens with the attack. */
const brass: Instrument = (v, t, spec) => {
  const f = freqOf(spec, 262);
  const g = gain(v);
  const end = adsr(g.gain, t, spec.dur * 0.95, 0.11 * spec.vel, 0.045, 0.15, 0.78, 0.16);
  const lp = filter(v, 'lowpass', 500, 1.2, g);
  lp.frequency.setValueAtTime(450, t);
  lp.frequency.linearRampToValueAtTime(2600 * (0.6 + 0.4 * spec.vel), t + 0.07);
  lp.frequency.linearRampToValueAtTime(1500, t + 0.3);
  return [osc(v, 'sawtooth', f, t, end, lp, -8), osc(v, 'sawtooth', f, t, end, lp, 0), osc(v, 'sawtooth', f, t, end, lp, 9)];
};

const pad: Instrument = (v, t, spec) => {
  const f = freqOf(spec, 220);
  const g = gain(v);
  const end = adsr(g.gain, t, spec.dur, 0.05 * spec.vel, Math.min(0.35, spec.dur * 0.4), 0.2, 0.85, 0.45);
  const lp = filter(v, 'lowpass', 1300, 0.6, g);
  return [osc(v, 'sawtooth', f, t, end, lp, -10), osc(v, 'sawtooth', f, t, end, lp, 10), osc(v, 'triangle', f, t, end, g)];
};

/** Bell: inharmonic sine partials with staggered exponential decays. */
const bell: Instrument = (v, t, spec) => {
  const f = freqOf(spec, 880);
  const sources: AudioScheduledSourceNode[] = [];
  const partials: Array<[number, number, number]> = [
    [1, 1, 1.5],
    [2.76, 0.4, 0.9],
    [5.4, 0.18, 0.5],
    [8.93, 0.07, 0.28],
  ];
  for (const [ratio, level, decay] of partials) {
    const g = gain(v);
    const end = perc(g.gain, t, 0.1 * spec.vel * level, 0.002, decay);
    sources.push(osc(v, 'sine', f * ratio, t, end, g));
  }
  return sources;
};

const celesta: Instrument = (v, t, spec) => {
  const f = freqOf(spec, 1047);
  const g = gain(v);
  const end = perc(g.gain, t, 0.11 * spec.vel, 0.002, 0.65);
  const g2 = gain(v);
  const end2 = perc(g2.gain, t, 0.03 * spec.vel, 0.001, 0.18);
  return [osc(v, 'sine', f, t, end, g), osc(v, 'sine', f * 4, t, end2, g2)];
};

/** Game-show buzzer (time's up). */
const buzz: Instrument = (v, t, spec) => {
  const f = freqOf(spec, 110);
  const g = gain(v);
  const end = adsr(g.gain, t, spec.dur, 0.16 * spec.vel, 0.012, 0.05, 0.85, 0.09);
  const lp = filter(v, 'lowpass', 1500, 2, g);
  return [osc(v, 'sawtooth', f, t, end, lp, -12), osc(v, 'sawtooth', f, t, end, lp, 12), osc(v, 'square', f / 2, t, end, lp)];
};

/** Gong / deep tubular bell. */
const gong: Instrument = (v, t, spec) => {
  const f = freqOf(spec, 98);
  const sources: AudioScheduledSourceNode[] = [];
  const partials: Array<[number, number, number]> = [
    [1, 1, 2.4],
    [1.48, 0.55, 1.8],
    [2.12, 0.35, 1.3],
    [2.83, 0.22, 0.9],
    [4.1, 0.12, 0.6],
  ];
  for (const [ratio, level, decay] of partials) {
    const g = gain(v);
    const end = perc(g.gain, t, 0.16 * spec.vel * level, 0.006, decay);
    sources.push(osc(v, 'sine', f * ratio, t, end, g));
  }
  return sources;
};

export const INSTRUMENTS: Record<InstrumentId, Instrument> = {
  kick,
  snare,
  clap,
  hat,
  openhat,
  shaker,
  sleigh,
  tick,
  woodblock,
  tom,
  timpani,
  crash,
  bass,
  pluck,
  lead,
  brass,
  pad,
  bell,
  celesta,
  buzz,
  gong,
};

/** Plays every note of a chord with one instrument (NaN note for unpitched drums). */
export function playNotes(v: VoiceTarget, inst: InstrumentId, time: number, notes: number[], vel: number, dur: number): AudioScheduledSourceNode[] {
  const fn = INSTRUMENTS[inst];
  const list = notes.length ? notes : [NaN];
  // Chords: scale each note down a little so a triad isn't three times as loud as one note.
  const scale = list.length > 1 ? 1 / Math.sqrt(list.length) : 1;
  const out: AudioScheduledSourceNode[] = [];
  for (const note of list) out.push(...fn(v, time, { note, vel: vel * scale, dur }));
  return out;
}
