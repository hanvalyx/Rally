/**
 * Leaderboard — dramatic: a 2-bar drum-roll and brass swell build, then a half-time groove with
 * brass stabs that loops until the host moves on (original composition).
 * 96 BPM, D minor: build Dm → Bb → A, loop Dm – Bb – Gm – A.
 * Christmas: sleigh bells on the groove and bell hits doubling the top of each chord.
 */
import { rhythm, seq, type TrackDefinition } from '../sequencer.ts';
import { BAR, bars, crescendo, hold, rest, stabs, voice, type TrackBuilder } from './common.ts';

const STAB_AT = [0, 6, 12];

export const leaderboardTrack: TrackBuilder = (theme): TrackDefinition => {
  const xmas = theme === 'christmas';
  return {
    id: 'leaderboard',
    bpm: 96,
    gain: 0.85,
    intro: {
      steps: 2 * BAR,
      voices: [
        voice('snare', crescendo(2 * BAR, 0.18, 0.85, { roll: true }), 0.8),
        voice('timpani', seq(rhythm('o...o...x...x...', 'D2'), rhythm('x...x...X.x.X.x.', 'A1'))),
        voice('brass', bars(hold('D4+F4+A4', BAR), `${hold('Bb3+D4+F4', 8)} ${hold('A3+C#4+E4', 8)}`), 0.85),
        voice('pad', bars(hold('D3+A3', BAR), `${hold('Bb2+F3', 8)} ${hold('A2+E3', 8)}`), 0.8),
        ...(xmas ? [voice('sleigh', crescendo(2 * BAR, 0.2, 0.8, { every: 2 }), 0.7)] : []),
      ],
    },
    loop: {
      steps: 4 * BAR,
      voices: [
        voice('crash', seq(rhythm('X'), rest(4 * BAR - 1)), 0.9),
        voice('kick', rhythm('X.......X.x.....')),
        voice('snare', rhythm('........X.......'), 0.8),
        voice('timpani', seq(rhythm('X.......x.......', 'D2'), rhythm('X.......x.......', 'Bb1'), rhythm('X.......x.......', 'G1'), rhythm('X.......x.x.x.x.', 'A1')), 0.8),
        xmas ? voice('sleigh', rhythm('o.x.o.x.o.x.o.x.'), 0.8) : voice('hat', rhythm('o.o.o.o.o.x.o.o.'), 0.8),
        voice(
          'bass',
          bars(
            'D2 - - . D2 . . . D2 - . . C2 . A1 .',
            'Bb1 - - . Bb1 . . . Bb1 - . . A1 . F1 .',
            'G1 - - . G1 . . . G1 - . . A1 . Bb1 .',
            'A1 - - . A1 . . . A1 - . . C#2 . E2 .',
          ),
        ),
        voice(
          'brass',
          bars(
            stabs('D4+F4+A4', STAB_AT, 2),
            stabs('Bb3+D4+F4', STAB_AT, 2),
            stabs('G3+Bb3+D4', STAB_AT, 2),
            `${hold('A3+C#4+E4', 8)} ${hold('C#4+E4+A4', 8)}`,
          ),
          0.9,
        ),
        voice('pad', bars(hold('D3+A3', BAR), hold('Bb2+F3', BAR), hold('G2+D3', BAR), hold('A2+E3', BAR)), 0.7),
        ...(xmas ? [voice('bell', bars(`A5 ${'. '.repeat(15)}`, `F5 ${'. '.repeat(15)}`, `D5 ${'. '.repeat(15)}`, `C#5 ${'. '.repeat(7)} E5 ${'. '.repeat(7)}`), 0.55)] : []),
      ],
    },
  };
};
