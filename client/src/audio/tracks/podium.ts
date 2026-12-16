/**
 * Podium — celebratory: a 2-bar brass fanfare, an upbeat 4-bar groove played three times, then a
 * final held chord (original composition). The track ends by itself (~30 s) so a podium left on
 * screen doesn't loop forever. 120 BPM, C major: C – F – G – C.
 * Christmas: bells double the fanfare and melody, sleigh bells shake throughout.
 */
import { rhythm, seq, type TrackDefinition } from '../sequencer.ts';
import { BAR, bars, crescendo, hold, rest, stabs, voice, type TrackBuilder } from './common.ts';

const FANFARE = bars('G4! . G4 . C5! - - - E5 . G5 - - - . .', `E5 . G5 . ${hold('C5+E5+G5+C6!', 12)}`);

const TUNE = bars(
  'E5 - G5 - C6 - - - B5 . G5 . E5 - . .',
  'F5 - A5 - C6 - - - A5 . F5 . C5 - . .',
  'D5 - G5 - B5 - - - A5 . G5 . D5 - . .',
  'E5 . G5 . C6! - - - - - - - . . . .',
);

const OFFBEATS = [2, 6, 10, 14];

export const podiumTrack: TrackBuilder = (theme): TrackDefinition => {
  const xmas = theme === 'christmas';
  return {
    id: 'podium',
    bpm: 120,
    gain: 0.9,
    intro: {
      steps: 2 * BAR,
      voices: [
        voice('brass', FANFARE),
        voice('timpani', seq(rhythm('X.......X.......', 'C2'), rhythm('X...............', 'G1')), 0.9),
        voice('snare', seq(rhythm('x.x.X.......x.x.'), rest(8), crescendo(8, 0.3, 0.9, { roll: true })), 0.7),
        voice('crash', seq(rest(BAR), rhythm('X'), rest(BAR - 1)), 0.9),
        voice('pad', bars(hold('C3+G3', BAR), hold('C3+G3+E4', BAR)), 0.8),
        ...(xmas ? [voice('bell', FANFARE, 0.6), voice('sleigh', rhythm('x.x.x.x.x.x.x.x.'), 0.8)] : []),
      ],
    },
    loop: {
      steps: 4 * BAR,
      voices: [
        voice('crash', seq(rhythm('X'), rest(4 * BAR - 1)), 0.7),
        voice('kick', rhythm('X...X...X...X...')),
        voice('clap', rhythm('....X.......X...'), 0.6),
        xmas ? voice('sleigh', rhythm('xoxoxoxoxoxoxoxo'), 0.8) : voice('openhat', rhythm('..x...x...x...x.'), 0.7),
        voice(
          'bass',
          bars(
            'C2 . C3 . C2 . C3 . C2 . C3 . C2 . C3 .',
            'F1 . F2 . F1 . F2 . F1 . F2 . F1 . F2 .',
            'G1 . G2 . G1 . G2 . G1 . G2 . G1 . G2 .',
            'C2 . C3 . C2 . C3 . C2 . C3 . G1 . B1 .',
          ),
        ),
        voice(xmas ? 'celesta' : 'pluck', bars(stabs('E4+G4+C5', OFFBEATS), stabs('F4+A4+C5', OFFBEATS), stabs('D4+G4+B4', OFFBEATS), stabs('E4+G4+C5', OFFBEATS)), 0.7),
        voice('brass', TUNE, 0.85),
        ...(xmas ? [voice('bell', TUNE, 0.5)] : []),
      ],
    },
    loops: 3,
    tail: {
      steps: 2 * BAR,
      voices: [
        voice('brass', bars(hold('C4+E4+G4+C5!', 2 * BAR - 4), '. . . .')),
        voice('pad', bars(hold('C3+G3+E4', 2 * BAR - 4), '. . . .'), 0.8),
        voice('timpani', seq(crescendo(8, 0.4, 1, { roll: true, note: 'C2' }), rhythm('X', 'C2'), rest(2 * BAR - 9))),
        voice('crash', seq(rhythm('X'), rest(7), rhythm('X'), rest(2 * BAR - 9))),
        voice('kick', seq(rhythm('X'), rest(7), rhythm('X'), rest(2 * BAR - 9))),
        ...(xmas ? [voice('bell', bars(hold('C5+G5', 2 * BAR - 4), '. . . .'), 0.6), voice('sleigh', seq(crescendo(BAR, 1, 0.2), rest(BAR)), 0.8)] : []),
      ],
    },
  };
};
