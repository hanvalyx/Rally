/**
 * OPTION_STYLES — the single source of truth for how answer option N looks.
 * Index 0..5 → colour + shape + letter. Colour is never the only cue: the six silhouettes and
 * the letters A–F identify an option on their own, and the fills also differ in lightness.
 * All class strings are static literals so Tailwind can see them.
 *
 * Two visual themes (shared/theme.ts) share the same token-based colour classes (the `opt-*`
 * tokens are re-valued per theme in styles.css); what differs per theme is the shape set, the
 * colour/shape names and the dimmed-border opacity:
 *  - classic:   Tangerine bolt, Cobalt hexagon, Citron star, Berry moon, Aqua plus, Lavender drop.
 *  - christmas: Holly red star, Pine green tree, Butter gold bell, Icy blue snowflake,
 *               Candy pink gift, Plum bauble.
 *
 * OPTION_STYLES / optionStyle() FOLLOW THE THEME, so existing callers need no changes:
 *  - `Icon` is a THEMED_SHAPES component (it reads useTheme() when it renders);
 *  - `borderDim` carries both themes' opacities, picked by <html data-theme> in CSS.
 * Their `colorName` / `shapeName` are the classic names (plain strings cannot follow the theme);
 * for the names of a specific theme use optionStyleFor(theme, i) or the useOptionStyles() hook.
 */
import type { ComponentType } from 'react';
import type { QuestionType } from '../../../shared/types.ts';
import type { ThemeName } from '../../../shared/theme.ts';
import { useTheme } from '../lib/theme.tsx';
import { CHRISTMAS_SHAPES, CLASSIC_SHAPES, THEMED_SHAPES, type ShapeProps } from './shapes.tsx';

export type OptionLetter = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

export interface OptionStyle {
  index: number;
  letter: OptionLetter;
  /** Human name of the colour ("Tangerine" classic, "Holly red" christmas). */
  colorName: string;
  /** Human name of the shape ("bolt" classic, "star" christmas). */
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
  /**
   * Border for dimmed (ghost) states. Classic keeps the original translucent borders
   * (A 45%, B 55%, C 45%, D 55%, E 45%, F 45%). Christmas opacities are tuned per colour so the
   * border stays >= 3:1 against the evergreen stage-800 tile interior and the stage-900 backdrop
   * (A 100%, B 70%, C 50%, D 50%, E 60%, F 90%).
   */
  borderDim: string;
  /** Ring in the option colour. */
  ring: string;
  /** SVG fill/stroke helpers. */
  fill: string;
  stroke: string;
  /** Raw CSS colour (var) for inline styles / gradients. */
  cssVar: string;
}

/** Everything that is the same in every theme (token-based colour classes). */
type SlotBase = Omit<OptionStyle, 'colorName' | 'shapeName' | 'Icon' | 'borderDim'>;

const SLOTS: readonly SlotBase[] = [
  {
    index: 0, letter: 'A',
    tile: 'bg-opt-a text-on-opt-a', bg: 'bg-opt-a', onText: 'text-on-opt-a', text: 'text-opt-a',
    border: 'border-opt-a', ring: 'ring-opt-a', fill: 'fill-opt-a', stroke: 'stroke-opt-a',
    cssVar: 'var(--color-opt-a)',
  },
  {
    index: 1, letter: 'B',
    tile: 'bg-opt-b text-on-opt-b', bg: 'bg-opt-b', onText: 'text-on-opt-b', text: 'text-opt-b',
    border: 'border-opt-b', ring: 'ring-opt-b', fill: 'fill-opt-b', stroke: 'stroke-opt-b',
    cssVar: 'var(--color-opt-b)',
  },
  {
    index: 2, letter: 'C',
    tile: 'bg-opt-c text-on-opt-c', bg: 'bg-opt-c', onText: 'text-on-opt-c', text: 'text-opt-c',
    border: 'border-opt-c', ring: 'ring-opt-c', fill: 'fill-opt-c', stroke: 'stroke-opt-c',
    cssVar: 'var(--color-opt-c)',
  },
  {
    index: 3, letter: 'D',
    tile: 'bg-opt-d text-on-opt-d', bg: 'bg-opt-d', onText: 'text-on-opt-d', text: 'text-opt-d',
    border: 'border-opt-d', ring: 'ring-opt-d', fill: 'fill-opt-d', stroke: 'stroke-opt-d',
    cssVar: 'var(--color-opt-d)',
  },
  {
    index: 4, letter: 'E',
    tile: 'bg-opt-e text-on-opt-e', bg: 'bg-opt-e', onText: 'text-on-opt-e', text: 'text-opt-e',
    border: 'border-opt-e', ring: 'ring-opt-e', fill: 'fill-opt-e', stroke: 'stroke-opt-e',
    cssVar: 'var(--color-opt-e)',
  },
  {
    index: 5, letter: 'F',
    tile: 'bg-opt-f text-on-opt-f', bg: 'bg-opt-f', onText: 'text-on-opt-f', text: 'text-opt-f',
    border: 'border-opt-f', ring: 'ring-opt-f', fill: 'fill-opt-f', stroke: 'stroke-opt-f',
    cssVar: 'var(--color-opt-f)',
  },
];

interface ThemeLook {
  colorName: string;
  shapeName: string;
  borderDim: string;
}

const LOOKS: Readonly<Record<ThemeName, readonly ThemeLook[]>> = {
  classic: [
    { colorName: 'Tangerine', shapeName: 'bolt', borderDim: 'border-opt-a/45' },
    { colorName: 'Cobalt', shapeName: 'hexagon', borderDim: 'border-opt-b/55' },
    { colorName: 'Citron', shapeName: 'star', borderDim: 'border-opt-c/45' },
    { colorName: 'Berry', shapeName: 'moon', borderDim: 'border-opt-d/55' },
    { colorName: 'Aqua', shapeName: 'plus', borderDim: 'border-opt-e/45' },
    { colorName: 'Lavender', shapeName: 'drop', borderDim: 'border-opt-f/45' },
  ],
  christmas: [
    { colorName: 'Holly red', shapeName: 'star', borderDim: 'border-opt-a' },
    { colorName: 'Pine green', shapeName: 'tree', borderDim: 'border-opt-b/70' },
    { colorName: 'Butter gold', shapeName: 'bell', borderDim: 'border-opt-c/50' },
    { colorName: 'Icy blue', shapeName: 'snowflake', borderDim: 'border-opt-d/50' },
    { colorName: 'Candy pink', shapeName: 'gift', borderDim: 'border-opt-e/60' },
    { colorName: 'Plum', shapeName: 'bauble', borderDim: 'border-opt-f/90' },
  ],
};

/**
 * Theme-following dimmed borders: the classic opacity, overridden under <html data-theme="christmas">
 * (the attribute the theme provider sets, which follows the game's theme on live game screens).
 */
const THEMED_BORDER_DIM: readonly string[] = [
  'border-opt-a/45 [[data-theme=christmas]_&]:border-opt-a',
  'border-opt-b/55 [[data-theme=christmas]_&]:border-opt-b/70',
  'border-opt-c/45 [[data-theme=christmas]_&]:border-opt-c/50',
  'border-opt-d/55 [[data-theme=christmas]_&]:border-opt-d/50',
  'border-opt-e/45 [[data-theme=christmas]_&]:border-opt-e/60',
  'border-opt-f/45 [[data-theme=christmas]_&]:border-opt-f/90',
];

function themeStyles(theme: ThemeName): readonly OptionStyle[] {
  const shapes = theme === 'christmas' ? CHRISTMAS_SHAPES : CLASSIC_SHAPES;
  return SLOTS.map((slot, i) => ({ ...slot, ...LOOKS[theme][i], Icon: shapes[i] }));
}

/** Classic option styles (fixed artwork, whatever the current theme). */
export const CLASSIC_OPTION_STYLES: readonly OptionStyle[] = themeStyles('classic');
/** Christmas option styles (fixed artwork, whatever the current theme). */
export const CHRISTMAS_OPTION_STYLES: readonly OptionStyle[] = themeStyles('christmas');

export const OPTION_STYLES_BY_THEME: Readonly<Record<ThemeName, readonly OptionStyle[]>> = {
  classic: CLASSIC_OPTION_STYLES,
  christmas: CHRISTMAS_OPTION_STYLES,
};

/**
 * The theme-following option styles (see the file header): `Icon` and `borderDim` follow the
 * current theme; `colorName` / `shapeName` are the classic names.
 */
export const OPTION_STYLES: readonly OptionStyle[] = SLOTS.map((slot, i) => ({
  ...slot,
  colorName: LOOKS.classic[i].colorName,
  shapeName: LOOKS.classic[i].shapeName,
  Icon: THEMED_SHAPES[i],
  borderDim: THEMED_BORDER_DIM[i],
}));

function wrap(index: number, n: number): number {
  return ((index % n) + n) % n;
}

/** Theme-following style for option `index` (wraps defensively beyond 6). */
export function optionStyle(index: number): OptionStyle {
  return OPTION_STYLES[wrap(index, OPTION_STYLES.length)];
}

/** Style for option `index` in a specific theme (wraps defensively beyond 6). */
export function optionStyleFor(theme: ThemeName, index: number): OptionStyle {
  const set = OPTION_STYLES_BY_THEME[theme] ?? CLASSIC_OPTION_STYLES;
  return set[wrap(index, set.length)];
}

/** The current theme's option styles (fixed per-theme names, artwork and borders). */
export function useOptionStyles(): readonly OptionStyle[] {
  const theme: ThemeName = useTheme().theme;
  return OPTION_STYLES_BY_THEME[theme] ?? CLASSIC_OPTION_STYLES;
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
