/**
 * Rally's answer shapes: one A–F set per visual theme (shared/theme.ts). Filled silhouettes on a
 * 48×48 grid with softened (round-joined) corners; currentColor fill. With the letter alongside,
 * colour is never the only cue, and each set's silhouettes are distinct at small sizes so shape
 * alone identifies an option.
 *
 *  - CLASSIC (Rally's original look): bolt, hexagon, star, moon, plus, drop.
 *  - CHRISTMAS: star, Christmas tree, swinging bell, snowflake, gift, bauble. Chunky shapes whose
 *    outlines are kept apart on purpose for the 18–24px icon sizes: measured as rasterised
 *    silhouettes (nonzero fill + the 2.5 stroke), every pair overlaps <= 0.70 IoU at 18px and 24px.
 *    The bell is tilted (a "jingle" swing) so it no longer shares the tree's symmetric
 *    narrow-top/wide-bottom outline, and the bauble's wavy ribbon cut-out keeps its round body from
 *    covering the tree's mass. Within a shape, all body subpaths wind the same way (so overlaps
 *    union); cut-outs (the bauble's loop hole and ribbon) wind the opposite way, which the nonzero
 *    rule turns into holes.
 *
 * Usually you want <OptionShape index={i} /> (or OptionStyle.Icon from ./options.ts, which is the
 * same thing per slot): it draws slot i in the CURRENT theme (useTheme().theme, which follows the
 * game's theme on live game screens). The named shapes below always draw their own artwork.
 */
import type { ComponentType, SVGProps } from 'react';
import type { ThemeName } from '../../../shared/theme.ts';
import { useTheme } from '../lib/theme.tsx';

export type ShapeProps = Omit<SVGProps<SVGSVGElement>, 'children'> & {
  /** px width/height (default 32). */
  size?: number;
  /** Accessible name; omit for decorative use (default). */
  title?: string;
};

function makeShape(name: string, d: string) {
  function Shape({ size = 32, title, className, ...rest }: ShapeProps) {
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 48 48"
        width={size}
        height={size}
        fill="currentColor"
        stroke="currentColor"
        strokeWidth={2.5}
        strokeLinejoin="round"
        role={title ? 'img' : undefined}
        aria-label={title}
        aria-hidden={title ? undefined : true}
        focusable="false"
        className={className}
        {...rest}
      >
        <path d={d} />
      </svg>
    );
  }
  Shape.displayName = `Shape${name}`;
  return Shape;
}

// ---------------------------------------------------------------------------
// Classic set (Rally's original artwork, unchanged)
// ---------------------------------------------------------------------------

/** Classic A · a lightning bolt. */
export const ShapeBolt = makeShape('Bolt', 'M30 3 L9 27.5 H22 L17 45 L39.5 19.5 H26.5 L33.5 3 Z');
/** Classic B · a hexagon. */
export const ShapeHexagon = makeShape('Hexagon', 'M24 3.5 L41.8 13.75 V34.25 L24 44.5 L6.2 34.25 V13.75 Z');
/** Classic C · a sharp five-point star (the original `ShapeStar` artwork; `ShapeStar` is now the festive one). */
export const ShapeClassicStar = makeShape(
  'ClassicStar',
  'M24 4 L29.29 17.72 L43.97 18.51 L32.56 27.78 L36.34 41.99 L24 34 L11.66 41.99 L15.44 27.78 L4.03 18.51 L18.71 17.72 Z',
);
/** Classic D · a crescent moon. */
export const ShapeMoon = makeShape('Moon', 'M25.43 4.06 A20 20 0 1 0 43.69 27.52 A15 15 0 1 1 25.43 4.06 Z');
/** Classic E · a plus sign. */
export const ShapePlus = makeShape('Plus', 'M18 4.5 H30 V18 H43.5 V30 H30 V43.5 H18 V30 H4.5 V18 H18 Z');
/** Classic F · a drop. */
export const ShapeDrop = makeShape('Drop', 'M24 3.5 C24 3.5 9.5 20 9.5 30 A14.5 14.5 0 0 0 38.5 30 C38.5 20 24 3.5 24 3.5 Z');

// ---------------------------------------------------------------------------
// Christmas set
// ---------------------------------------------------------------------------

/** Christmas A · a chubby five-point star with rounded tips. */
export const ShapeStar = makeShape(
  'Star',
  'M23 5.78Q24 3.5 25 5.78L29.05 15.03Q29.88 16.91 31.92 17.11L41.97 18.11Q44.45 18.36 42.59 20.01L35.04 26.73Q33.51 28.09 33.95 30.09L36.11 39.96Q36.64 42.39 34.49 41.14L25.77 36.04Q24 35 22.23 36.04L13.51 41.14Q11.36 42.39 11.89 39.96L14.05 30.09Q14.49 28.09 12.96 26.73L5.41 20.01Q3.55 18.36 6.03 18.11L16.08 17.11Q18.12 16.91 18.95 15.03Z',
);

/** Christmas B · a three-tier Christmas tree on a trunk (deep tier notches, so the zigzag edge survives at 18px). */
export const ShapeTree = makeShape(
  'Tree',
  'M24 3.5L36 16.5H28.5L40 27.5H32L43 39H28.5V45H19.5V39H5L16 27.5H8L19.5 16.5H12Z',
);

/**
 * Christmas C · a jingle bell mid-swing (tilted 20°), with its hanging loop and clapper. The tilt is baked
 * into the coordinates (rotate -20° and scale 0.94 about the bell, then centred in the grid), so
 * the stroke stays 2.5 like the other shapes.
 */
export const ShapeBell = makeShape(
  'Bell',
  'M14.81 10.52C8.27 12.9 6.51 19.34 8.89 25.87L10.95 31.53C12.14 34.8 10.91 37.74 8.16 40.35L9.15 43.08L40.07 31.83L39.07 29.09C35.29 28.87 32.46 27.4 31.27 24.13L29.21 18.48C26.83 11.94 21.34 8.14 14.81 10.52Z' +
    'M10.77 9.74A3.53 3.53 -20 1 0 17.4 7.32A3.53 3.53 -20 1 0 10.77 9.74Z' +
    'M19.97 39.15A4.93 4.93 -20 0 0 29.25 35.77Z',
);

/** Christmas D · a chunky six-arm snowflake (thick arms, small V branches, open gaps between arms). */
export const ShapeSnowflake = makeShape(
  'Snowflake',
  [
    'M21 24L21 5L27 5L27 24Z',
    'M22.37 9.53L26.47 6.33L28.93 9.48L24.84 12.68Z',
    'M23.16 12.68L19.07 9.48L21.53 6.33L25.63 9.53Z',
    'M22.5 21.4L38.95 11.9L41.95 17.1L25.5 26.6Z',
    'M35.72 15.36L40.54 17.31L39.04 21.02L34.22 19.07Z',
    'M33.38 17.62L34.11 12.47L38.07 13.02L37.34 18.17Z',
    'M25.5 21.4L41.95 30.9L38.95 36.1L22.5 26.6Z',
    'M37.34 29.83L38.07 34.98L34.11 35.53L33.38 30.38Z',
    'M34.22 28.93L39.04 26.98L40.54 30.69L35.72 32.64Z',
    'M27 24L27 43L21 43L21 24Z',
    'M25.63 38.47L21.53 41.67L19.07 38.52L23.16 35.32Z',
    'M24.84 35.32L28.93 38.52L26.47 41.67L22.37 38.47Z',
    'M25.5 26.6L9.05 36.1L6.05 30.9L22.5 21.4Z',
    'M12.28 32.64L7.46 30.69L8.96 26.98L13.78 28.93Z',
    'M14.62 30.38L13.89 35.53L9.93 34.98L10.66 29.83Z',
    'M22.5 26.6L6.05 17.1L9.05 11.9L25.5 21.4Z',
    'M10.66 18.17L9.93 13.02L13.89 12.47L14.62 17.62Z',
    'M13.78 19.07L8.96 21.02L7.46 17.31L12.28 15.36Z',
    'M27 18.8L30 24L27 29.2L21 29.2L18 24L21 18.8Z',
  ].join(''),
);

/** Christmas E · a wrapped gift: bow, lid and box (the gap between lid and box reads as the lid's edge). */
export const ShapeGift = makeShape(
  'Gift',
  'M24 17C19 17 12.8 17 12 13.4C11 8.6 19.5 8.2 24 17Z' +
    'M24 17C28.5 8.2 37 8.6 36 13.4C35.2 17 29 17 24 17Z' +
    'M5.5 17H42.5V25H5.5Z' +
    'M8.5 30H39.5V44H8.5Z',
);

/** Christmas F · a round Christmas bauble with its cap, hanging loop and a wavy ribbon band. */
export const ShapeBauble = makeShape(
  'Bauble',
  'M7.5 29.5A16.5 16.5 0 1 1 40.5 29.5A16.5 16.5 0 1 1 7.5 29.5Z' +
    'M16.5 10.5H31.5V16.5H16.5Z' +
    // Hanging loop: outer ring clockwise, inner hole counter-clockwise (nonzero leaves a hole).
    'M19 6.75A5 5 0 1 1 29 6.75A5 5 0 1 1 19 6.75Z' +
    'M21.6 6.75A2.4 2.4 0 1 0 26.4 6.75A2.4 2.4 0 1 0 21.6 6.75Z' +
    // Wavy ribbon cut-out, counter-clockwise, kept inside the ball (its round ends stop short of the rim).
    'M36.5 26.5Q33.375 23.1 30.25 26.5Q27.125 29.9 24 26.5Q20.875 23.1 17.75 26.5Q14.625 29.9 11.5 26.5A3.5 3.5 0 0 0 11.5 33.5' +
    'Q14.625 36.9 17.75 33.5Q20.875 30.1 24 33.5Q27.125 36.9 30.25 33.5Q33.375 30.1 36.5 33.5A3.5 3.5 0 0 0 36.5 26.5Z',
);

// ---------------------------------------------------------------------------
// Per-theme sets + the theme-following option shape
// ---------------------------------------------------------------------------

export type ShapeComponent = ComponentType<ShapeProps>;

/** Classic A–F (index = answer slot). */
export const CLASSIC_SHAPES: readonly ShapeComponent[] = [ShapeBolt, ShapeHexagon, ShapeClassicStar, ShapeMoon, ShapePlus, ShapeDrop];
/** Christmas A–F (index = answer slot). */
export const CHRISTMAS_SHAPES: readonly ShapeComponent[] = [ShapeStar, ShapeTree, ShapeBell, ShapeSnowflake, ShapeGift, ShapeBauble];

export const SHAPES_BY_THEME: Readonly<Record<ThemeName, readonly ShapeComponent[]>> = {
  classic: CLASSIC_SHAPES,
  christmas: CHRISTMAS_SHAPES,
};

/** The shape for answer slot `index` in `theme` (wraps defensively beyond 6). */
export function shapeFor(theme: ThemeName, index: number): ShapeComponent {
  const set = SHAPES_BY_THEME[theme] ?? CLASSIC_SHAPES;
  const n = set.length;
  return set[((index % n) + n) % n];
}

export type OptionShapeProps = ShapeProps & {
  /** Answer slot (0 = A … 5 = F). */
  index: number;
  /** Force a theme's artwork (default: the current theme from useTheme()). */
  theme?: ThemeName;
};

/** Answer slot `index` drawn in the current theme's shape set (or `theme`, when given). */
export function OptionShape({ index, theme, ...rest }: OptionShapeProps) {
  const current = useTheme().theme;
  const Shape = shapeFor(theme ?? current, index);
  return <Shape {...rest} />;
}

function makeThemedShape(index: number, letter: string): ShapeComponent {
  function ThemedShape(props: ShapeProps) {
    return <OptionShape index={index} {...props} />;
  }
  ThemedShape.displayName = `OptionShape${letter}`;
  return ThemedShape;
}

/**
 * One stable component per answer slot that follows the theme (A–F). These are the
 * `OptionStyle.Icon` components, so `<s.Icon size={…} />` callers switch artwork with the theme.
 */
export const THEMED_SHAPES: readonly ShapeComponent[] = ['A', 'B', 'C', 'D', 'E', 'F'].map((letter, i) => makeThemedShape(i, letter));
