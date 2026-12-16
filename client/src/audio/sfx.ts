/**
 * Original synth sound effects (one function per cue; see manifest.ts to replace any with a file).
 *   countdownTick — each beat of the 3-2-1 (the last beat is pitched up)
 *   countdownGo   — accent the moment answers open
 *   timeUp        — answers lock: a short two-tone buzzer (Classic) / a deep bell (Christmas)
 *   reveal        — rising sting when the correct answer is shown
 * Christmas versions keep the same rhythm and length, with bell timbres and sleigh bells.
 */
import type { ThemeName } from '../../../shared/theme.ts';
import type { SfxId } from './manifest.ts';
import { noteToMidi as n } from './sequencer.ts';
import { playNotes, type InstrumentId, type VoiceTarget } from './synth.ts';

export interface SfxOptions {
  theme: ThemeName;
  /** countdownTick: beats left (3, 2, 1…). */
  step?: number;
}

export interface SfxResult {
  sources: AudioScheduledSourceNode[];
  /** Seconds until the effect has fully decayed. */
  duration: number;
}

export type SfxRenderer = (v: VoiceTarget, time: number, options: SfxOptions) => SfxResult;

type Note = [inst: InstrumentId, at: number, notes: number[], vel: number, dur: number];

function render(v: VoiceTarget, time: number, notes: Note[], duration: number): SfxResult {
  const sources: AudioScheduledSourceNode[] = [];
  for (const [inst, at, list, vel, dur] of notes) sources.push(...playNotes(v, inst, time + at, list, vel, dur));
  return { sources, duration };
}

const countdownTick: SfxRenderer = (v, t, { theme, step = 3 }) => {
  const last = step <= 1;
  if (theme === 'christmas') {
    return render(v, t, [
      ['bell', 0, [n(last ? 'E6' : 'A5')], 0.9, 0.3],
      ['sleigh', 0, [], 0.7, 0.1],
    ], 1.4);
  }
  return render(v, t, [
    ['woodblock', 0, [n(last ? 'E6' : 'A5')], 1, 0.08],
    ['tom', 0, [n(last ? 'A2' : 'E2')], 0.55, 0.2],
  ], 0.4);
};

const countdownGo: SfxRenderer = (v, t, { theme }) => {
  if (theme === 'christmas') {
    return render(v, t, [
      ['bell', 0, [n('A5'), n('C#6'), n('E6')], 1, 0.4],
      ['celesta', 0, [n('A6')], 0.8, 0.3],
      ['sleigh', 0, [], 1, 0.15],
      ['sleigh', 0.09, [], 0.7, 0.15],
      ['crash', 0, [], 0.45, 0.6],
    ], 1.6);
  }
  return render(v, t, [
    ['brass', 0, [n('A4'), n('C#5'), n('E5'), n('A5')], 1, 0.22],
    ['kick', 0, [], 1, 0.2],
    ['crash', 0, [], 0.6, 0.5],
  ], 1.2);
};

const timeUp: SfxRenderer = (v, t, { theme }) => {
  if (theme === 'christmas') {
    return render(v, t, [
      ['gong', 0, [n('G2')], 1, 1],
      ['bell', 0.02, [n('G4')], 0.6, 1],
      ['sleigh', 0, [], 0.6, 0.12],
    ], 2.6);
  }
  return render(v, t, [
    ['buzz', 0, [n('D3')], 1, 0.2],
    ['buzz', 0.24, [n('A2')], 1, 0.36],
  ], 0.75);
};

const reveal: SfxRenderer = (v, t, { theme }) => {
  const arp = ['C5', 'E5', 'G5', 'C6'].map((x) => n(x));
  const gap = 0.07;
  if (theme === 'christmas') {
    return render(v, t, [
      ...arp.map((note, i): Note => ['bell', i * gap, [note], 0.85, 0.3]),
      ['celesta', 4 * gap, [n('E6'), n('G6')], 0.8, 0.4],
      ['sleigh', 0, [], 0.6, 0.12],
      ['sleigh', 2 * gap, [], 0.7, 0.12],
      ['sleigh', 4 * gap, [], 0.9, 0.15],
    ], 1.8);
  }
  return render(v, t, [
    ...arp.map((note, i): Note => ['pluck', i * gap, [note], 0.95, 0.12]),
    ['brass', 4 * gap, [n('C5'), n('E5'), n('G5')], 0.85, 0.45],
    ['crash', 4 * gap, [], 0.35, 0.6],
  ], 1.4);
};

export const SYNTH_SFX: Record<SfxId, SfxRenderer> = { countdownTick, countdownGo, timeUp, reveal };
