/**
 * Lobby — a light, friendly shuffle while players join (original composition).
 * 112 BPM, C major, I–vi–IV–V. 8-bar loop: groove for 4 bars, then a melody on top.
 * Christmas: sleigh bells instead of hi-hats, celesta stabs and a bell melody.
 */
import { rhythm, seq, type TrackDefinition } from '../sequencer.ts';
import { BAR, bars, rest, stabs, voice, type TrackBuilder } from './common.ts';

const CHORDS = ['E4+G4+C5', 'E4+A4+C5', 'F4+A4+C5', 'D4+G4+B4'];
const OFFBEATS = [2, 6, 10, 14];

export const lobbyTrack: TrackBuilder = (theme): TrackDefinition => {
  const xmas = theme === 'christmas';
  const chords = bars(...CHORDS.map((c) => stabs(c, OFFBEATS)));
  const tune = bars(
    'E5 - G5 . C6 - . . B5 . G5 . E5 - . .',
    'C5 - E5 . A5 - . . G5 . E5 . C5 - . .',
    'A4 . C5 . F5 - . . E5 . C5 . A4 . C5 .',
    'D5 - . . G5 - . . B4 . D5 . G4 - - .',
  );
  return {
    id: 'lobby',
    bpm: 112,
    swing: 0.14,
    gain: 0.8,
    loop: {
      steps: 8 * BAR,
      voices: [
        voice('kick', rhythm('X.......X.....o.'), xmas ? 0.75 : 0.85),
        voice('clap', rhythm('....x.......x...'), xmas ? 0.5 : 0.6),
        xmas ? voice('sleigh', rhythm('o.x.o.x.o.x.o.x.'), 0.9) : voice('hat', rhythm('..x...x...x...x.'), 0.9),
        voice(
          'bass',
          bars(
            'C2 - . . C2 . G2 . C2 - . . G2 . E2 .',
            'A1 - . . A1 . E2 . A1 - . . E2 . G2 .',
            'F1 - . . F1 . C2 . F1 - . . C2 . A1 .',
            'G1 - . . G1 . D2 . G1 - . . B1 . D2 .',
          ),
        ),
        voice(xmas ? 'celesta' : 'pluck', chords, xmas ? 0.7 : 0.8),
        voice(xmas ? 'bell' : 'lead', seq(rest(4 * BAR), tune), xmas ? 0.8 : 0.7),
      ],
    },
  };
};
