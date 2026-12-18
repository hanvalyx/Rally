/**
 * Geometry shared by the Christmas cast artwork (./ChristmasCast.tsx): the character's art box, where
 * the head image sits in it (HEAD_IMAGE geometry from shared/cast.ts), the palette, and small path
 * helpers (mirroring, fluffy fur outlines, sparkles). Pure functions only — no React, no DOM.
 */
import { HEAD_IMAGE } from '../../../../shared/cast.ts';

/** One character's art box (SVG user units). The figure stands on y ≈ 268, centred on x = CX. */
export const CHAR_VIEW = { w: 220, h: 280 } as const;
export const CX = CHAR_VIEW.w / 2;

/**
 * Where the square head image goes in the character art box. Uniform scale only (the image is drawn
 * with preserveAspectRatio "xMidYMid meet", so a non-square upload is letterboxed, never stretched).
 */
export const HEAD_BOX = { x: CX - 72, y: 20, size: 144 } as const;

/** HEAD_IMAGE fractions → art units. */
export const headX = (u: number): number => HEAD_BOX.x + u * HEAD_BOX.size;
export const headY = (v: number): number => HEAD_BOX.y + v * HEAD_BOX.size;

/** Key lines of the head image in art units (the hat brim and fur collar are drawn around these). */
export const HAT_LINE_Y = headY(HEAD_IMAGE.hatLine);
export const CHIN_Y = headY(HEAD_IMAGE.chinLine);
export const FACE_CX = headX(HEAD_IMAGE.centerX);

/** Neck pivot: the head group tilts around this point (inside the fur collar, so no cut edge ever shows). */
export const NECK = { x: CX, y: 160 } as const;
/** Ground contact point (bottom centre of the feet): hops, sways and squashes pivot here. */
export const FEET = { x: CX, y: 266 } as const;

/** Artwork palette: Christmas red / evergreen / gold on snow white, ink outlines (matches SantaHost). */
export const INK = '#221a1d';
export const PAL = {
  red: '#e3263b',
  redLight: '#ff6170',
  redDark: '#a8102a',
  fur: '#ffffff',
  furShade: '#d6e2ee',
  curl: '#aebfd1',
  gold: '#ffc83d',
  goldLight: '#fff1b5',
  goldDark: '#d98e0b',
  green: '#25b062',
  greenLight: '#6fe09a',
  greenDark: '#0d6534',
  boot: '#2b2328',
  bootLight: '#574a52',
  skinLight: '#ffe6cf',
  skin: '#ffc9a0',
  skinShade: '#ef9f78',
  mouth: '#7d1530',
  tongue: '#ff6f86',
  cheek: '#ff6f8e',
} as const;

/** Round to 2 decimals (short, stable SVG numbers). */
export function rnd(n: number): number {
  return Math.round(n * 100) / 100;
}

const ARITY: Record<string, number> = { M: 2, L: 2, T: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, A: 7, Z: 0 };

/**
 * Mirror an SVG path horizontally around x = axis. Absolute commands only (M L H V C S Q T A Z), which is
 * all the artwork uses; a relative command throws so a typo can't silently draw a broken shape.
 */
export function mirrorPath(d: string, axis: number = CX): string {
  const tokens = d.match(/[A-Za-z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g) ?? [];
  const out: string[] = [];
  let cmd = '';
  let i = 0;
  const mx = (x: number) => rnd(2 * axis - x);
  while (i < tokens.length) {
    const t = tokens[i];
    if (/^[A-Za-z]$/.test(t)) {
      if (t !== t.toUpperCase()) throw new Error(`mirrorPath: relative command "${t}" is not supported`);
      if (!(t in ARITY)) throw new Error(`mirrorPath: unknown command "${t}"`);
      cmd = t;
      out.push(cmd);
      i++;
      continue;
    }
    const n = ARITY[cmd];
    if (!n) throw new Error('mirrorPath: number without a command');
    const a = tokens.slice(i, i + n).map(Number);
    if (a.length < n || a.some((v) => Number.isNaN(v))) throw new Error('mirrorPath: truncated path');
    i += n;
    switch (cmd) {
      case 'H':
        out.push(String(mx(a[0])));
        break;
      case 'V':
        out.push(String(a[0]));
        break;
      case 'A':
        out.push(`${a[0]} ${a[1]} ${-a[2]} ${a[3]} ${a[4] ? 0 : 1} ${mx(a[5])} ${a[6]}`);
        break;
      default: {
        const pts: string[] = [];
        for (let k = 0; k < n; k += 2) pts.push(`${mx(a[k])} ${a[k + 1]}`);
        out.push(pts.join(' '));
      }
    }
  }
  return out.join('');
}

export type Pt = readonly [number, number];

/**
 * A closed "fluffy" outline through `points` (listed clockwise on screen): each edge bulges outward
 * by `bulge` units as a soft scallop, which reads as fur (brims, collars, cuffs, pom-poms).
 */
export function fluffyPath(points: readonly Pt[], bulge: number): string {
  const n = points.length;
  let d = `M${rnd(points[0][0])} ${rnd(points[0][1])}`;
  for (let i = 0; i < n; i++) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[(i + 1) % n];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    // Clockwise on screen (y down): the outward normal of an edge is (dy, -dx).
    const cx = (x1 + x2) / 2 + (dy / len) * bulge;
    const cy = (y1 + y2) / 2 - (dx / len) * bulge;
    d += `Q${rnd(cx)} ${rnd(cy)} ${rnd(x2)} ${rnd(y2)}`;
  }
  return `${d}Z`;
}

/** Points on an ellipse, clockwise on screen from angle `from` (degrees, 0 = +x, 90 = down). */
export function ellipsePoints(cx: number, cy: number, rx: number, ry: number, count: number, from = -90): Pt[] {
  return Array.from({ length: count }, (_, i) => {
    const a = ((from + (360 * i) / count) * Math.PI) / 180;
    return [rnd(cx + Math.cos(a) * rx), rnd(cy + Math.sin(a) * ry)] as Pt;
  });
}

/** A fluffy fur ball (pom-pom, snow puff). */
export function puffPath(cx: number, cy: number, r: number, lobes = 9): string {
  return fluffyPath(ellipsePoints(cx, cy, r * 0.86, r * 0.86, lobes), r * 0.2);
}

/** Four-point sparkle centred on (x, y), radius r. */
export function sparklePath(x: number, y: number, r: number): string {
  const k = r * 0.22;
  return `M${rnd(x)} ${rnd(y - r)}Q${rnd(x + k)} ${rnd(y - k)} ${rnd(x + r)} ${rnd(y)}Q${rnd(x + k)} ${rnd(y + k)} ${rnd(x)} ${rnd(y + r)}Q${rnd(x - k)} ${rnd(y + k)} ${rnd(x - r)} ${rnd(y)}Q${rnd(x - k)} ${rnd(y - k)} ${rnd(x)} ${rnd(y - r)}Z`;
}

/** A React-safe id fragment from useId() output (which may contain characters like ':' or '«»'). */
export function safeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '');
}
