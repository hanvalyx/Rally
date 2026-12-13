/**
 * Programmatically generated quiz images (PNG) for the seed, demo and load-test scripts.
 * Everything is drawn with scripts/lib/png.ts: no binary fixtures, no external assets.
 */
import {
  createRaster,
  drawText,
  encodePng,
  fillCircle,
  fillEllipse,
  fillPolygon,
  fillRect,
  hex,
  regularPolygon,
  starPolygon,
  textWidth,
  type Point,
  type Raster,
} from './png.ts';

export interface GeneratedImage {
  png: Buffer;
  width: number;
  height: number;
  /** Suggested alt text describing the picture. */
  alt: string;
}

function done(r: Raster, alt: string): GeneratedImage {
  return { png: encodePng(r), width: r.width, height: r.height, alt };
}

/** Thin frame so light images stay visible on light backgrounds. */
function frame(r: Raster, color = '#cbd5e1', t = 2): void {
  const c = hex(color);
  fillRect(r, 0, 0, r.width, t, c);
  fillRect(r, 0, r.height - t, r.width, t, c);
  fillRect(r, 0, 0, t, r.height, c);
  fillRect(r, r.width - t, 0, t, r.height, c);
}

// ---------------------------------------------------------------------------
// Bar chart (prompt image)
// ---------------------------------------------------------------------------

export interface Bar {
  label: string; // digits / 'Q' only (tiny bitmap font)
  value: number;
  color: string;
}

export function barChart(bars: readonly Bar[], alt: string, width = 640, height = 360): GeneratedImage {
  const r = createRaster(width, height, hex('#f8fafc'));
  const left = 56;
  const right = width - 32;
  const top = 48;
  const bottom = height - 56;
  const max = Math.max(...bars.map((b) => b.value));
  const axis = hex('#334155');

  // Gridlines every 25% of the max value.
  for (let i = 1; i <= 4; i++) {
    const y = bottom - ((bottom - top) * i) / 4;
    fillRect(r, left, y, right - left, 1, hex('#e2e8f0'));
  }
  fillRect(r, left - 2, top - 8, 3, bottom - top + 8, axis); // y axis
  fillRect(r, left - 2, bottom, right - left + 2, 3, axis); // x axis

  const slot = (right - left) / bars.length;
  const barW = slot * 0.56;
  bars.forEach((b, i) => {
    const h = ((bottom - top) * b.value) / max;
    const x = left + slot * i + (slot - barW) / 2;
    fillRect(r, x, bottom - h, barW, h, hex(b.color));
    const value = String(b.value);
    drawText(r, value, x + (barW - textWidth(value, 3)) / 2, bottom - h - 28, 3, axis);
    drawText(r, b.label, x + (barW - textWidth(b.label, 4)) / 2, bottom + 14, 4, axis);
  });
  frame(r);
  return done(r, alt);
}

// ---------------------------------------------------------------------------
// Flags (tricolours)
// ---------------------------------------------------------------------------

export function tricolour(
  colors: readonly [string, string, string],
  orientation: 'vertical' | 'horizontal',
  alt: string,
  width = 300,
  height = 200,
): GeneratedImage {
  const r = createRaster(width, height);
  colors.forEach((c, i) => {
    if (orientation === 'vertical') fillRect(r, (width / 3) * i, 0, width / 3 + 1, height, hex(c));
    else fillRect(r, 0, (height / 3) * i, width, height / 3 + 1, hex(c));
  });
  frame(r, '#94a3b8', 2);
  return done(r, alt);
}

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

export type ShapeKind = 'triangle' | 'square' | 'diamond' | 'pentagon' | 'hexagon' | 'octagon' | 'circle' | 'oval' | 'star';

function shapePoints(kind: ShapeKind, cx: number, cy: number, size: number): Point[] | null {
  switch (kind) {
    case 'triangle':
      return regularPolygon(cx, cy + size * 0.12, size, 3);
    case 'square':
      return regularPolygon(cx, cy, size * 1.05, 4, Math.PI / 4);
    case 'diamond':
      return [
        [cx, cy - size],
        [cx + size * 0.7, cy],
        [cx, cy + size],
        [cx - size * 0.7, cy],
      ];
    case 'pentagon':
      return regularPolygon(cx, cy + size * 0.05, size, 5);
    case 'hexagon':
      return regularPolygon(cx, cy, size, 6, 0);
    case 'octagon':
      return regularPolygon(cx, cy, size, 8, Math.PI / 8);
    case 'star':
      return starPolygon(cx, cy + size * 0.05, size, size * 0.45);
    default:
      return null;
  }
}

function drawShape(r: Raster, kind: ShapeKind, cx: number, cy: number, size: number, color: string): void {
  const c = hex(color);
  if (kind === 'circle') fillCircle(r, cx, cy, size * 0.9, c);
  else if (kind === 'oval') fillEllipse(r, cx, cy, size * 1.15, size * 0.65, c);
  else fillPolygon(r, shapePoints(kind, cx, cy, size)!, c);
}

/** One shape centred on a coloured tile (good for answer-option images). */
export function shapeTile(kind: ShapeKind, fg: string, bg: string, alt: string, width = 300, height = 200): GeneratedImage {
  const r = createRaster(width, height, hex(bg));
  drawShape(r, kind, width / 2, height / 2, Math.min(width, height) * 0.36, fg);
  frame(r, '#94a3b8', 2);
  return done(r, alt);
}

/** A single large shape (prompt image). */
export function shapePoster(kind: ShapeKind, fg: string, bg: string, alt: string, width = 640, height = 360): GeneratedImage {
  return shapeTile(kind, fg, bg, alt, width, height);
}

/** Several colourful shapes scattered on one banner (decorative prompt image). */
export function shapeCollage(alt: string, width = 640, height = 360): GeneratedImage {
  const r = createRaster(width, height, hex('#0f172a'));
  const items: [ShapeKind, number, number, number, string][] = [
    ['circle', 0.14, 0.3, 46, '#38bdf8'],
    ['triangle', 0.36, 0.68, 58, '#f97316'],
    ['square', 0.58, 0.3, 46, '#a3e635'],
    ['hexagon', 0.82, 0.62, 56, '#facc15'],
    ['star', 0.88, 0.22, 34, '#f472b6'],
    ['pentagon', 0.12, 0.78, 36, '#c084fc'],
  ];
  for (const [kind, fx, fy, size, color] of items) drawShape(r, kind, width * fx, height * fy, size, color);
  return done(r, alt);
}
