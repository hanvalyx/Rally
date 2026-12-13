/**
 * OPTION_STYLES — the single source of truth for how answer option N looks.
 * Index 0..5 → colour + original shape + letter. Colour is never the only cue.
 * All class strings are static literals so Tailwind can see them.
 */
import type { ComponentType } from 'react';
import type { QuestionType } from '../../../shared/types.ts';
import { ShapeBolt, ShapeDrop, ShapeHexagon, ShapeMoon, ShapePlus, ShapeStar, type ShapeProps } from './shapes.tsx';

export type OptionLetter = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

export interface OptionStyle {
  index: number;
  letter: OptionLetter;
  /** Human name of the colour ("Tangerine"). */
  colorName: string;
  /** Human name of the shape ("bolt"). */
  shapeName: string;
  /** Shape icon component (filled, currentColor). */
  Icon: ComponentType<ShapeProps>;
  /** Fill + paired text colour, e.g. 'bg-opt-a text-on-opt-a'. Use for tiles/buttons. */
  tile: string;
  /** Background only. */
  bg: string;
  /** Text colour that reads ON the fill. */
  onText: string;
  /** The option colour as a text colour (icons on dark/light surfaces, not body text on light). */
  text: string;
  /** Border in the option colour. */
  border: string;
  /** Translucent border for dimmed states. */
  borderDim: string;
  /** Ring in the option colour. */
  ring: string;
  /** SVG fill/stroke helpers. */
  fill: string;
  stroke: string;
  /** Raw CSS colour (var) for inline styles / gradients. */
  cssVar: string;
}

export const OPTION_STYLES: readonly OptionStyle[] = [
  {
    index: 0, letter: 'A', colorName: 'Tangerine', shapeName: 'bolt', Icon: ShapeBolt,
    tile: 'bg-opt-a text-on-opt-a', bg: 'bg-opt-a', onText: 'text-on-opt-a', text: 'text-opt-a',
    border: 'border-opt-a', borderDim: 'border-opt-a/45', ring: 'ring-opt-a', fill: 'fill-opt-a', stroke: 'stroke-opt-a',
    cssVar: 'var(--color-opt-a)',
  },
  {
    index: 1, letter: 'B', colorName: 'Cobalt', shapeName: 'hexagon', Icon: ShapeHexagon,
    tile: 'bg-opt-b text-on-opt-b', bg: 'bg-opt-b', onText: 'text-on-opt-b', text: 'text-opt-b',
    border: 'border-opt-b', borderDim: 'border-opt-b/55', ring: 'ring-opt-b', fill: 'fill-opt-b', stroke: 'stroke-opt-b',
    cssVar: 'var(--color-opt-b)',
  },
  {
    index: 2, letter: 'C', colorName: 'Citron', shapeName: 'star', Icon: ShapeStar,
    tile: 'bg-opt-c text-on-opt-c', bg: 'bg-opt-c', onText: 'text-on-opt-c', text: 'text-opt-c',
    border: 'border-opt-c', borderDim: 'border-opt-c/45', ring: 'ring-opt-c', fill: 'fill-opt-c', stroke: 'stroke-opt-c',
    cssVar: 'var(--color-opt-c)',
  },
  {
    index: 3, letter: 'D', colorName: 'Berry', shapeName: 'moon', Icon: ShapeMoon,
    tile: 'bg-opt-d text-on-opt-d', bg: 'bg-opt-d', onText: 'text-on-opt-d', text: 'text-opt-d',
    border: 'border-opt-d', borderDim: 'border-opt-d/55', ring: 'ring-opt-d', fill: 'fill-opt-d', stroke: 'stroke-opt-d',
    cssVar: 'var(--color-opt-d)',
  },
  {
    index: 4, letter: 'E', colorName: 'Aqua', shapeName: 'plus', Icon: ShapePlus,
    tile: 'bg-opt-e text-on-opt-e', bg: 'bg-opt-e', onText: 'text-on-opt-e', text: 'text-opt-e',
    border: 'border-opt-e', borderDim: 'border-opt-e/45', ring: 'ring-opt-e', fill: 'fill-opt-e', stroke: 'stroke-opt-e',
    cssVar: 'var(--color-opt-e)',
  },
  {
    index: 5, letter: 'F', colorName: 'Lavender', shapeName: 'drop', Icon: ShapeDrop,
    tile: 'bg-opt-f text-on-opt-f', bg: 'bg-opt-f', onText: 'text-on-opt-f', text: 'text-opt-f',
    border: 'border-opt-f', borderDim: 'border-opt-f/45', ring: 'ring-opt-f', fill: 'fill-opt-f', stroke: 'stroke-opt-f',
    cssVar: 'var(--color-opt-f)',
  },
];

/** Style for option `index` (wraps defensively beyond 6). */
export function optionStyle(index: number): OptionStyle {
  const n = OPTION_STYLES.length;
  return OPTION_STYLES[((index % n) + n) % n];
}

/** Short, user-facing name of each question type (editor type picker, badges). */
export const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  single: 'Single answer',
  multi: 'Multiple answers',
  truefalse: 'True or false',
  poll: 'Poll',
};

/** Instruction shown to players/projector for each type. */
export const QUESTION_TYPE_HINTS: Record<QuestionType, string> = {
  single: 'Pick one answer',
  multi: 'Pick every correct answer',
  truefalse: 'True or false?',
  poll: 'No right answer, no points',
};
