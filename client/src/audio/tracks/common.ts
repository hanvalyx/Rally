/**
 * Small helpers for writing synth tracks (see ../sequencer.ts for the pattern notation).
 * All Rally tracks are 4/4 with 16 steps per bar.
 */
import type { ThemeName } from '../../../../shared/theme.ts';
import { melody, noteToMidi, type Hit, type Pattern, type TrackDefinition, type Voice } from '../sequencer.ts';
import type { InstrumentId } from '../synth.ts';

export const BAR = 16;

/** A chord (or note) held for `steps` steps: hold('C4+E4', 4) → 'C4+E4 - - -'. */
export function hold(chord: string, steps: number): string {
  return [chord, ...Array.from({ length: Math.max(0, steps - 1) }, () => '-')].join(' ');
}

/** One bar with `chord` struck at the given steps (each held `len` steps). */
export function stabs(chord: string, at: readonly number[], len = 1, steps = BAR): string {
  const tokens: string[] = Array.from({ length: steps }, () => '.');
  for (const i of at) {
    if (i < 0 || i >= steps) continue;
    tokens[i] = chord;
    for (let k = 1; k < len && i + k < steps; k++) tokens[i + k] = '-';
  }
  return tokens.join(' ');
}

/** `steps` rests. */
export function rest(steps: number): Pattern {
  return Array.from({ length: steps }, () => null);
}

/** A hit on every step with velocity ramping from `from` to `to` (drum-roll builds). */
export function crescendo(steps: number, from: number, to: number, options: { roll?: boolean; note?: string; every?: number } = {}): Pattern {
  const notes = options.note ? [noteToMidi(options.note)] : [];
  const every = Math.max(1, options.every ?? 1);
  return Array.from({ length: steps }, (_, i): Hit | null =>
    i % every === 0 ? { vel: from + ((to - from) * i) / Math.max(1, steps - 1), notes, len: 1, roll: options.roll } : null,
  );
}

export function voice(inst: InstrumentId, pattern: Pattern, gain?: number): Voice {
  return { inst, pattern, gain };
}

export function bars(...barSources: string[]): Pattern {
  return melody(barSources.join(' '));
}

export type TrackBuilder = (theme: ThemeName) => TrackDefinition;
