/**
 * Rally's original answer-shape set (A–F): bolt, hexagon, star, moon, plus, drop.
 * Filled silhouettes on a 48×48 grid with softened corners; currentColor fill.
 * Each silhouette is distinct at small sizes so shape alone identifies an option.
 */
import type { SVGProps } from 'react';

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

export const ShapeBolt = makeShape('Bolt', 'M30 3 L9 27.5 H22 L17 45 L39.5 19.5 H26.5 L33.5 3 Z');
export const ShapeHexagon = makeShape('Hexagon', 'M24 3.5 L41.8 13.75 V34.25 L24 44.5 L6.2 34.25 V13.75 Z');
export const ShapeStar = makeShape(
  'Star',
  'M24 4 L29.29 17.72 L43.97 18.51 L32.56 27.78 L36.34 41.99 L24 34 L11.66 41.99 L15.44 27.78 L4.03 18.51 L18.71 17.72 Z',
);
export const ShapeMoon = makeShape('Moon', 'M25.43 4.06 A20 20 0 1 0 43.69 27.52 A15 15 0 1 1 25.43 4.06 Z');
export const ShapePlus = makeShape('Plus', 'M18 4.5 H30 V18 H43.5 V30 H30 V43.5 H18 V30 H4.5 V18 H18 Z');
export const ShapeDrop = makeShape('Drop', 'M24 3.5 C24 3.5 9.5 20 9.5 30 A14.5 14.5 0 0 0 38.5 30 C38.5 20 24 3.5 24 3.5 Z');
