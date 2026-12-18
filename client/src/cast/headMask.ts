/**
 * The soft head-shaped mask every saved cast head is cut with (Christmas cast, see shared/cast.ts).
 *
 * Geometry lives in HEAD_IMAGE space: (u, v) are fractions of the square head image (0..1, v down),
 * so the same mask works at any pixel size (the saved PNG is HEAD_IMAGE.size = 512 px).
 *
 *  - A generous rounded "head + hair" silhouette (HEAD_MASK_OUTLINES.hair, the default): almost the
 *    full square width at hair/temple height and still wide beside the jaw, so voluminous or long
 *    hair is kept down to the collar (the Santa hat covers the top); only the bottom corners
 *    (shoulders, shirt, lanyard) are dropped.
 *  - A tighter face oval (HEAD_MASK_OUTLINES.face) for photos whose background was NOT removed —
 *    there the mask itself is the visible outline, so it hugs the face and shows less backdrop.
 *  - Each outline is the 50 % contour; alpha fades smoothly over ±feather across it (measured along
 *    rays from HEAD_MASK.center).
 *  - Below the chin both fade out vertically (HEAD_MASK.chinFadeStart .. chinFadeEnd, just under
 *    HEAD_IMAGE.chinLine) so the neck/collar vanishes under the costume's fur collar.
 *
 * Along any ray from HEAD_MASK.center the alpha never increases (tested), so there are no holes or
 * halos. The same numbers drive renderHeadRGBA() (process.ts), the canvas mask the editor draws with
 * headMaskImage(), and the editor's guide overlay (headMaskPath()).
 */
import { HEAD_IMAGE } from '../../../shared/cast.ts';

export type MaskPoint = readonly [number, number];

/** 'hair' (default) = generous head + hair silhouette; 'face' = tighter oval for un-cut-out photos. */
export type HeadMaskShape = 'hair' | 'face';
export const HEAD_MASK_SHAPES: readonly HeadMaskShape[] = ['hair', 'face'];

/** Right halves, top centre → bottom centre (fractions of the head square). */
const RIGHT_HALVES: Record<HeadMaskShape, readonly MaskPoint[]> = {
  hair: [
    [0.5, 0.012],
    [0.72, 0.036],
    [0.875, 0.13],
    [0.952, 0.3],
    [0.962, 0.48],
    [0.945, 0.65],
    [0.885, 0.8],
    [0.775, 0.905],
    [0.635, 0.962],
    [0.5, 0.978],
  ],
  face: [
    [0.5, 0.06],
    [0.69, 0.085],
    [0.82, 0.17],
    [0.875, 0.31],
    [0.885, 0.47],
    [0.862, 0.62],
    [0.8, 0.752],
    [0.71, 0.862],
    [0.6, 0.935],
    [0.5, 0.962],
  ],
};

function mirror(right: readonly MaskPoint[]): readonly MaskPoint[] {
  return [
    ...right,
    ...right
      .slice(1, -1)
      .reverse()
      .map(([u, v]): MaskPoint => [1 - u, v]),
  ];
}

/** Closed outline control points per shape, clockwise (on screen) from the top centre; symmetric. */
export const HEAD_MASK_OUTLINES: Record<HeadMaskShape, readonly MaskPoint[]> = {
  hair: mirror(RIGHT_HALVES.hair),
  face: mirror(RIGHT_HALVES.face),
};

/** The default ('hair') outline. */
export const HEAD_MASK_OUTLINE: readonly MaskPoint[] = HEAD_MASK_OUTLINES.hair;

export const HEAD_MASK = {
  /** Rays are measured from here (inside the face, so every outline is star-shaped around it). */
  center: [0.5, 0.5] as MaskPoint,
  /** Half-width of the soft edge across the outline (alpha 1 at -feather, 0 at +feather), per shape. */
  feather: { hair: 0.03, face: 0.04 } as Record<HeadMaskShape, number>,
  /** Vertical fade below the chin: alpha 1 above chinFadeStart, 0 below chinFadeEnd. */
  chinFadeStart: HEAD_IMAGE.chinLine + 0.015,
  chinFadeEnd: HEAD_IMAGE.chinLine + 0.075,
} as const;

const SEGMENT_STEPS = 32;
const ANGLE_STEPS = 1440;

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

type Segment = [MaskPoint, MaskPoint, MaskPoint, MaskPoint];

/** Uniform Catmull-Rom → cubic Bézier control points for each closed-outline segment. */
function bezierSegments(points: readonly MaskPoint[]): Segment[] {
  const n = points.length;
  const segs: Segment[] = [];
  for (let i = 0; i < n; i++) {
    const p0 = points[(i - 1 + n) % n];
    const p1 = points[i];
    const p2 = points[(i + 1) % n];
    const p3 = points[(i + 2) % n];
    const c1: MaskPoint = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2: MaskPoint = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    segs.push([p1, c1, c2, p2]);
  }
  return segs;
}

const SEGMENTS: Record<HeadMaskShape, Segment[]> = {
  hair: bezierSegments(HEAD_MASK_OUTLINES.hair),
  face: bezierSegments(HEAD_MASK_OUTLINES.face),
};

/** The smooth outline sampled as a dense closed polygon (fractions). */
export function headMaskPolygon(shape: HeadMaskShape = 'hair'): MaskPoint[] {
  const out: MaskPoint[] = [];
  for (const [p0, p1, p2, p3] of SEGMENTS[shape]) {
    for (let s = 0; s < SEGMENT_STEPS; s++) {
      const t = s / SEGMENT_STEPS;
      const mt = 1 - t;
      const a = mt * mt * mt;
      const b = 3 * mt * mt * t;
      const c = 3 * mt * t * t;
      const d = t * t * t;
      out.push([a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]]);
    }
  }
  return out;
}

/** Distance from HEAD_MASK.center to the outline for ANGLE_STEPS evenly spaced ray angles. */
function edgeRadiusTable(shape: HeadMaskShape): Float64Array {
  const poly = headMaskPolygon(shape);
  const [cx, cy] = HEAD_MASK.center;
  const table = new Float64Array(ANGLE_STEPS);
  for (let i = 0; i < ANGLE_STEPS; i++) {
    const theta = (i / ANGLE_STEPS) * Math.PI * 2;
    const dx = Math.cos(theta);
    const dy = Math.sin(theta);
    let best = Infinity;
    for (let k = 0; k < poly.length; k++) {
      const [ax, ay] = poly[k];
      const [bx, by] = poly[(k + 1) % poly.length];
      // Solve C + t·D = A + s·(B − A), t > 0, 0 ≤ s ≤ 1.
      const ex = bx - ax;
      const ey = by - ay;
      const den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-12) continue;
      const qx = ax - cx;
      const qy = ay - cy;
      const t = (qx * ey - qy * ex) / den;
      const s = (qx * dy - qy * dx) / den;
      if (t > 0 && s >= -1e-9 && s <= 1 + 1e-9 && t < best) best = t;
    }
    table[i] = best;
  }
  return table;
}

const EDGE_RADIUS: Record<HeadMaskShape, Float64Array> = {
  hair: edgeRadiusTable('hair'),
  face: edgeRadiusTable('face'),
};

function edgeRadius(table: Float64Array, theta: number): number {
  let f = (theta / (Math.PI * 2)) * ANGLE_STEPS;
  f = ((f % ANGLE_STEPS) + ANGLE_STEPS) % ANGLE_STEPS;
  const i0 = Math.floor(f);
  const t = f - i0;
  return table[i0] * (1 - t) + table[(i0 + 1) % ANGLE_STEPS] * t;
}

/**
 * Mask alpha (0..1) at (u, v), fractions of the head square. 1 = keep the photo, 0 = transparent.
 */
export function headMaskAlpha(u: number, v: number, shape: HeadMaskShape = 'hair'): number {
  const dx = u - HEAD_MASK.center[0];
  const dy = v - HEAD_MASK.center[1];
  const r = Math.hypot(dx, dy);
  const re = edgeRadius(EDGE_RADIUS[shape], Math.atan2(dy, dx));
  const f = HEAD_MASK.feather[shape];
  const radial = 1 - smoothstep(re - f, re + f, r);
  if (radial <= 0) return 0;
  return radial * (1 - smoothstep(HEAD_MASK.chinFadeStart, HEAD_MASK.chinFadeEnd, v));
}

const mapCache = new Map<string, Float32Array>();

/** Row-major size×size alpha map sampled at pixel centres (cached per size + shape; do not mutate). */
export function headMaskAlphaMap(size: number = HEAD_IMAGE.size, shape: HeadMaskShape = 'hair'): Float32Array {
  const n = Math.max(1, Math.round(size));
  const key = `${shape}:${n}`;
  const cached = mapCache.get(key);
  if (cached) return cached;
  const map = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    const v = (y + 0.5) / n;
    for (let x = 0; x < n; x++) map[y * n + x] = headMaskAlpha((x + 0.5) / n, v, shape);
  }
  mapCache.set(key, map);
  return map;
}

/**
 * The mask as an RGBA image (white, alpha = mask) — put it on a canvas and draw it with
 * globalCompositeOperation = 'destination-in' over the transformed photo to cut the head out
 * exactly like renderHeadRGBA() does.
 */
export function headMaskImage(
  size: number = HEAD_IMAGE.size,
  shape: HeadMaskShape = 'hair',
): { data: Uint8ClampedArray<ArrayBuffer>; width: number; height: number } {
  const map = headMaskAlphaMap(size, shape);
  const n = Math.max(1, Math.round(size));
  const data = new Uint8ClampedArray(n * n * 4);
  for (let i = 0; i < map.length; i++) {
    const o = i * 4;
    data[o] = 255;
    data[o + 1] = 255;
    data[o + 2] = 255;
    data[o + 3] = Math.round(map[i] * 255);
  }
  return { data, width: n, height: n };
}

const fmt = (n: number) => String(Math.round(n * 100) / 100);

/**
 * SVG path (absolute coordinates in a size×size viewBox) of the outline — the 50 % contour of the
 * mask, for the editor's guide overlay. The chin fade is a horizontal band: draw
 * HEAD_MASK.chinFadeStart / chinFadeEnd (× size) as lines if wanted.
 */
export function headMaskPath(size: number = HEAD_IMAGE.size, shape: HeadMaskShape = 'hair'): string {
  const segs = SEGMENTS[shape];
  const p = (pt: MaskPoint) => `${fmt(pt[0] * size)} ${fmt(pt[1] * size)}`;
  const parts = [`M ${p(segs[0][0])}`];
  for (const [, c1, c2, end] of segs) parts.push(`C ${p(c1)} ${p(c2)} ${p(end)}`);
  parts.push('Z');
  return parts.join(' ');
}
