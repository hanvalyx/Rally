/**
 * Question — energetic and suspenseful, with a clock-like ticking pulse (original composition).
 * 126 BPM, A minor: Am – Am – F – E. 4-bar loop restarted for every question.
 * Tension (the last 5 seconds before the deadline): same chords, the ticks double to sixteenths,
 * four-on-the-floor kick, open hats, a snare build and a faster arpeggio.
 * Christmas: celesta arpeggio, sleigh bells, bell accents on each bar.
 */
import { rhythm, type TrackDefinition } from '../sequencer.ts';
import { BAR, bars, hold, voice, type TrackBuilder } from './common.ts';

const PAD = [hold('A3+C4+E4', BAR), hold('A3+C4+E4', BAR), hold('F3+A3+C4', BAR), hold('E3+G#3+B3', BAR)];

const BASS = bars(
  'A1 . A1 . A2 . A1 . A1 . A1 . A2 . A1 .',
  'A1 . A1 . A2 . A1 . A1 . A1 . A2 . C2 .',
  'F1 . F1 . F2 . F1 . F1 . F1 . F2 . F1 .',
  'E1 . E1 . E2 . E1 . E1 . E1 . E2 . G#1 .',
);

const ARP = bars(
  'A4 . C5 . E5 . C5 . A4 . C5 . E5 . C5 .',
  'A4 . C5 . E5 . C5 . A4 . D5 . E5 . D5 .',
  'A4 . C5 . F5 . C5 . A4 . C5 . F5 . C5 .',
  'G#4 . B4 . E5 . B4 . G#4 . B4 . E5 . D5 .',
);

const ARP_FAST = bars(
  'A4 C5 E5 C5 A4 C5 E5 A5 A4 C5 E5 C5 A4 C5 E5 A5',
  'A4 C5 E5 C5 A4 D5 E5 A5 A4 C5 E5 C5 A4 D5 E5 A5',
  'A4 C5 F5 C5 A4 C5 F5 A5 A4 C5 F5 C5 A4 C5 F5 A5',
  'G#4 B4 E5 B4 G#4 B4 E5 G#5 B4 D5 E5 G#5 B5 G#5 E5 D5',
);

const ACCENTS = bars(`A5 ${'. '.repeat(15)}`, `E5 ${'. '.repeat(15)}`, `F5 ${'. '.repeat(15)}`, `G#5 ${'. '.repeat(15)}`);

export const questionTrack: TrackBuilder = (theme): TrackDefinition => {
  const xmas = theme === 'christmas';
  const arpInst = xmas ? 'celesta' : 'pluck';
  return {
    id: 'question',
    bpm: 126,
    gain: 0.85,
    loop: {
      steps: 4 * BAR,
      voices: [
        voice('tick', rhythm('X.o.x.o.x.o.x.o.', 'A6')),
        voice('kick', rhythm('X.....x.X...x...'), 0.85),
        voice('snare', rhythm('....o.......x...'), 0.55),
        ...(xmas ? [voice('sleigh', rhythm('o...x...o...x...'), 0.7), voice('bell', ACCENTS, 0.5)] : []),
        voice('bass', BASS, 0.9),
        voice(arpInst, ARP, 0.7),
        voice('pad', bars(...PAD), 0.8),
      ],
    },
    tension: {
      steps: 4 * BAR,
      voices: [
        voice('tick', rhythm('XoxoXoxoXoxoXoxo', 'A6'), 1),
        voice('kick', rhythm('X...X...X...X...'), 0.9),
        voice('snare', rhythm('....x.......x.xo'), 0.65),
        xmas ? voice('sleigh', rhythm('xoxoxoxoxoxoxoxo'), 0.8) : voice('openhat', rhythm('..x...x...x...x.'), 0.8),
        ...(xmas ? [voice('bell', ACCENTS, 0.6)] : []),
        voice('bass', bars(
          'A1 . A2 . A1 . A2 . A1 . A2 . A1 . A2 .',
          'A1 . A2 . A1 . A2 . A1 . A2 . A1 . A2 .',
          'F1 . F2 . F1 . F2 . F1 . F2 . F1 . F2 .',
          'E1 . E2 . E1 . E2 . E1 . E2 . G#1 . B1 .',
        ), 0.95),
        voice(arpInst, ARP_FAST, 0.75),
        voice('pad', bars(...PAD), 0.9),
      ],
    },
  };
};
