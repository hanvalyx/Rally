/**
 * Christmas cast photo processing (client/src/cast/process.ts + headMask.ts) — pure functions over
 * RGBA buffers, so everything runs here in node on synthetic images:
 *
 *  - removePlainBackground: uniform and gradient backgrounds are removed, everything enclosed by the
 *    subject (light "eye" pixels as bright as the wall) is kept, edges carry no background tint (halo),
 *    a busy / two-tone border → confident: false, already-transparent input is kept as is.
 *  - findHeadLandmarks / suggestCrop: a synthetic person (hair, skin face, darker neck, shirt) is found
 *    and placed with the chin near HEAD_IMAGE.chinLine and the face on the centre line; the alpha-only
 *    silhouette fallback; the no-information default.
 *  - cropToMatrix / renderHeadRGBA: exact pixel mapping for zoom, offsets, rotation and output size.
 *  - headMask: alpha never increases along rays from the centre, edges/corners/below-chin are clear,
 *    the hair zone is kept, the SVG guide path is well formed (both shapes).
 *  - downscaleRGBA, clampCrop, determinism.
 */
import { describe, expect, it } from 'vitest';
import { CAST_CROP_LIMITS, HEAD_IMAGE, type CastCrop } from '../../shared/cast.ts';
import {
  applyMatrix,
  clampCrop,
  colorDistance,
  cropFromLandmarks,
  cropToMatrix,
  downscaleRGBA,
  findHeadLandmarks,
  invertMatrix,
  maskShapeFor,
  removePlainBackground,
  renderHeadRGBA,
  suggestCrop,
  type RgbaImage,
} from '../../client/src/cast/process.ts';
import {
  HEAD_MASK,
  HEAD_MASK_OUTLINES,
  HEAD_MASK_SHAPES,
  headMaskAlpha,
  headMaskAlphaMap,
  headMaskImage,
  headMaskPath,
} from '../../client/src/cast/headMask.ts';

// ---------------------------------------------------------------------------
// Synthetic image helpers
// ---------------------------------------------------------------------------

type RGB = readonly [number, number, number];

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function blank(w: number, h: number, bg: (x: number, y: number) => RGB | null): RgbaImage {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = bg(x, y);
      const o = (y * w + x) * 4;
      if (!c) continue;
      data[o] = c[0];
      data[o + 1] = c[1];
      data[o + 2] = c[2];
      data[o + 3] = 255;
    }
  }
  return { data, width: w, height: h };
}

function paint(img: RgbaImage, inside: (x: number, y: number) => boolean, c: RGB): void {
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if (!inside(x + 0.5, y + 0.5)) continue;
      const o = (y * img.width + x) * 4;
      img.data[o] = c[0];
      img.data[o + 1] = c[1];
      img.data[o + 2] = c[2];
      img.data[o + 3] = 255;
    }
  }
}

const ellipse = (cx: number, cy: number, rx: number, ry: number) => (x: number, y: number) =>
  ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
const rect = (x0: number, y0: number, x1: number, y1: number) => (x: number, y: number) =>
  x >= x0 && x < x1 && y >= y0 && y < y1;

const px = (img: RgbaImage, x: number, y: number) => {
  const o = (y * img.width + x) * 4;
  return [img.data[o], img.data[o + 1], img.data[o + 2], img.data[o + 3]] as const;
};

/** Head-and-shoulders "portrait": hair top y=38, face (skin) chin y=202, face centre x=120. */
const PERSON = { w: 240, h: 300, top: 38, chin: 202, centerX: 120 };
const SKIN: RGB = [226, 178, 148];
const NECK: RGB = [190, 145, 118];
const HAIR: RGB = [40, 30, 25];
const SHIRT: RGB = [70, 75, 85];
const EYE_WHITE: RGB = [250, 250, 250];

function person(bg: ((x: number, y: number) => RGB | null) | null, seed = 1): RgbaImage {
  const rnd = mulberry32(seed);
  const img = blank(PERSON.w, PERSON.h, bg ?? (() => null));
  paint(img, (x, y) => rect(30, 235, 210, 300)(x, y) || ellipse(120, 250, 90, 30)(x, y), SHIRT);
  paint(img, ellipse(120, 120, 66, 82), HAIR);
  paint(img, rect(92, 170, 148, 242), NECK);
  paint(img, ellipse(120, 140, 50, 62), SKIN);
  for (const ex of [100, 140]) {
    paint(img, ellipse(ex, 130, 8, 5), [35, 25, 20]);
    paint(img, rect(ex - 1, 129, ex + 2, 132), EYE_WHITE); // as light as the wall: must be kept
  }
  paint(img, rect(108, 174, 132, 177), [150, 80, 80]);
  // A little sensor noise on everything opaque.
  for (let i = 0; i < img.data.length; i += 4) {
    if (!img.data[i + 3]) continue;
    for (let c = 0; c < 3; c++) img.data[i + c] = img.data[i + c] + Math.round((rnd() - 0.5) * 4);
  }
  return img;
}

const WALL: RGB = [242, 242, 240];

// ---------------------------------------------------------------------------
// Background removal
// ---------------------------------------------------------------------------

describe('removePlainBackground', () => {
  it('removes a uniform background and keeps everything enclosed (light pixels inside the subject)', () => {
    const img = person(() => WALL);
    const r = removePlainBackground(img);
    expect(r.confident).toBe(true);
    expect(r.rgba.width).toBe(img.width);
    expect(r.alpha.length).toBe(img.width * img.height);
    // Corners and the wall beside the head are gone.
    for (const [x, y] of [[0, 0], [239, 0], [5, 150], [230, 150], [10, 280]] as const) expect(px(r.rgba, x, y)[3]).toBe(0);
    // Eye whites are as bright as the wall but enclosed by the face → kept, untouched.
    for (const ex of [100, 140]) {
      const p = px(r.rgba, ex, 130);
      expect(p[3]).toBe(255);
      expect(colorDistance(p[0], p[1], p[2], ...EYE_WHITE)).toBeLessThan(6);
    }
    // Face, hair and shirt interiors are opaque.
    expect(px(r.rgba, 120, 150)[3]).toBe(255);
    expect(px(r.rgba, 120, 50)[3]).toBe(255);
    expect(px(r.rgba, 120, 290)[3]).toBe(255);
    // Coverage ≈ the area outside the drawn shapes.
    let outside = 0;
    const ref = person(null);
    for (let i = 3; i < ref.data.length; i += 4) if (!ref.data[i]) outside++;
    expect(r.backgroundCoverage).toBeGreaterThan((outside / (240 * 300)) * 0.95);
    expect(r.backgroundCoverage).toBeLessThan((outside / (240 * 300)) * 1.05);
    expect(r.background.r).toBeGreaterThan(236);
  });

  it('feathers the edge without a light halo (edge pixels take the subject colour)', () => {
    // Dark disc with a 3 px antialiased ramp into a white wall.
    const w = 120;
    const img = blank(w, w, (x, y) => {
      const d = Math.hypot(x + 0.5 - 60, y + 0.5 - 60) - 35;
      const t = Math.min(1, Math.max(0, (d + 1.5) / 3)); // 0 inside … 1 outside
      const v = (c: number) => Math.round(c * (1 - t) + 255 * t);
      return [v(40), v(30), v(25)];
    });
    const r = removePlainBackground(img);
    expect(r.confident).toBe(true);
    let soft = 0;
    for (let i = 0; i < w * w; i++) {
      const a = r.rgba.data[i * 4 + 3];
      if (a === 0 || a === 255) continue;
      soft++;
      // Semi-transparent pixels must be subject-coloured, never wall-tinted.
      expect(Math.max(r.rgba.data[i * 4], r.rgba.data[i * 4 + 1], r.rgba.data[i * 4 + 2])).toBeLessThan(110);
    }
    expect(soft).toBeGreaterThan(50); // there is a soft edge
    expect(px(r.rgba, 60, 60)[3]).toBe(255);
    expect(px(r.rgba, 60, 5)[3]).toBe(0);
  });

  it('follows a smooth gradient / vignette background', () => {
    const img = person((x, y) => {
      const d = Math.hypot(x - 120, y - 140) / 200;
      const v = 250 - 60 * d * d - y * 0.05;
      return [v, v - 3, v - 8];
    });
    const r = removePlainBackground(img);
    expect(r.confident).toBe(true);
    for (const [x, y] of [[0, 0], [239, 299 - 70], [3, 120], [236, 120]] as const) expect(px(r.rgba, x, y)[3]).toBe(0);
    expect(px(r.rgba, 120, 140)[3]).toBe(255);
  });

  it('is not confident on a busy border', () => {
    const rnd = mulberry32(42);
    const noisy = person(() => [Math.round(rnd() * 255), Math.round(rnd() * 255), Math.round(rnd() * 255)]);
    expect(removePlainBackground(noisy).confident).toBe(false);
    const split = person((x) => (x < 120 ? [200, 40, 40] : [40, 60, 200]));
    expect(removePlainBackground(split).confident).toBe(false);
  });

  it('keeps an already cut-out (transparent) image as it is', () => {
    const img = person(null);
    const r = removePlainBackground(img);
    expect(r.confident).toBe(true);
    for (let i = 3; i < img.data.length; i += 4) expect(r.rgba.data[i]).toBe(img.data[i]);
  });

  it('is deterministic', () => {
    const img = person(() => WALL, 7);
    const a = removePlainBackground(img);
    const b = removePlainBackground(img);
    expect(Buffer.from(a.rgba.data).equals(Buffer.from(b.rgba.data))).toBe(true);
    expect(a.backgroundCoverage).toBe(b.backgroundCoverage);
  });

  it('rejects malformed images', () => {
    expect(() => removePlainBackground({ data: new Uint8ClampedArray(10), width: 4, height: 4 })).toThrow(RangeError);
    expect(() => removePlainBackground({ data: new Uint8ClampedArray(0), width: 0, height: 0 })).toThrow(RangeError);
  });
});

// ---------------------------------------------------------------------------
// Auto crop
// ---------------------------------------------------------------------------

describe('findHeadLandmarks / suggestCrop', () => {
  const S = HEAD_IMAGE.size;

  it('finds the face of a cut-out person and puts the chin on chinLine, the face on the centre line', () => {
    const img = removePlainBackground(person(() => WALL)).rgba;
    const lm = findHeadLandmarks(img.data, img.width, img.height);
    expect(lm.method).toBe('face');
    expect(lm.top).toBeGreaterThanOrEqual(PERSON.top - 1);
    expect(lm.top).toBeLessThanOrEqual(PERSON.top + 2);
    expect(Math.abs(lm.chin - PERSON.chin)).toBeLessThan(12);
    expect(Math.abs(lm.centerX - PERSON.centerX)).toBeLessThan(3);
    expect(lm.hairline).toBeGreaterThan(lm.top as number);
    expect(lm.hairline).toBeLessThan(140); // above the eyes

    const crop = suggestCrop(img.data, img.width, img.height);
    expect(crop.rotation).toBe(0);
    const m = cropToMatrix(crop, img.width, img.height);
    const [cx, chinY] = applyMatrix(m, PERSON.centerX, PERSON.chin);
    expect(Math.abs(cx / S - HEAD_IMAGE.centerX)).toBeLessThan(0.01);
    expect(Math.abs(chinY / S - HEAD_IMAGE.chinLine)).toBeLessThan(0.04);
    // The estimated landmarks land exactly on the guides.
    const [, hy] = applyMatrix(m, lm.centerX, lm.hairline);
    expect(Math.abs(hy - HEAD_IMAGE.hatLine * S)).toBeLessThan(1);
    // The whole head (hair top to chin) fits in the square: nothing cut off at the top.
    const [, topY] = applyMatrix(m, PERSON.centerX, PERSON.top);
    expect(topY).toBeGreaterThan(0);
  });

  it('works on the uncut photo too (colour only, no silhouette)', () => {
    const img = person(() => WALL);
    const lm = findHeadLandmarks(img.data, img.width, img.height);
    expect(lm.method).toBe('face');
    expect(lm.top).toBeNull();
    expect(Math.abs(lm.chin - PERSON.chin)).toBeLessThan(12);
    expect(Math.abs(lm.centerX - PERSON.centerX)).toBeLessThan(3);
  });

  it('falls back to the silhouette when only an alpha channel is given', () => {
    const r = removePlainBackground(person(() => WALL));
    const lm = findHeadLandmarks(r.alpha, r.rgba.width, r.rgba.height);
    expect(lm.method).toBe('silhouette');
    expect(Math.abs((lm.top as number) - PERSON.top)).toBeLessThanOrEqual(2);
    expect(Math.abs(lm.centerX - PERSON.centerX)).toBeLessThan(3);
    const headHeight = PERSON.chin - PERSON.top;
    expect(Math.abs(lm.chin - PERSON.chin)).toBeLessThan(headHeight * 0.15);
  });

  it('keeps the face centred even when long hair hangs to one side', () => {
    const img = person(() => WALL);
    paint(img, rect(170, 120, 215, 290), HAIR); // a long lock on the right only
    const cut = removePlainBackground(img).rgba;
    const lm = findHeadLandmarks(cut.data, cut.width, cut.height);
    expect(lm.method).toBe('face');
    expect(Math.abs(lm.centerX - PERSON.centerX)).toBeLessThan(3);
  });

  it('returns a sane default when there is nothing to go on', () => {
    const grey = blank(200, 100, () => [128, 128, 128]);
    const lm = findHeadLandmarks(grey.data, 200, 100);
    expect(lm.method).toBe('default');
    const crop = suggestCrop(grey.data, 200, 100);
    expect(crop.zoom).toBeGreaterThan(1);
    expect(crop.x).toBe(0);
    expect(clampCrop(crop)).toEqual(crop);
  });

  it('is deterministic and always within CAST_CROP_LIMITS', () => {
    const img = removePlainBackground(person(() => WALL, 3)).rgba;
    const a = suggestCrop(img.data, img.width, img.height);
    const b = suggestCrop(img.data, img.width, img.height);
    expect(a).toEqual(b);
    expect(clampCrop(a)).toEqual(a);
    // A tiny head far off-centre still yields an in-range crop.
    const extreme = cropFromLandmarks({ hairline: 0, chin: 0.5, centerX: 4000 }, 5000, 5000);
    expect(extreme.zoom).toBeLessThanOrEqual(CAST_CROP_LIMITS.zoom.max);
    expect(extreme.x).toBeGreaterThanOrEqual(CAST_CROP_LIMITS.offset.min);
  });
});

// ---------------------------------------------------------------------------
// Transform + rendering
// ---------------------------------------------------------------------------

describe('cropToMatrix / renderHeadRGBA', () => {
  const S = HEAD_IMAGE.size;
  const crop = (c: Partial<CastCrop>): CastCrop => ({ zoom: 1, x: 0, y: 0, rotation: 0, ...c });

  it('maps the photo centre to the square centre plus the offset (in 512-px units at any size)', () => {
    const m = cropToMatrix(crop({ x: 100, y: -40 }), 64, 32);
    expect(applyMatrix(m, 32, 16)).toEqual([356, 216]);
    const half = cropToMatrix(crop({ x: 100, y: -40 }), 64, 32, 256);
    const [hx, hy] = applyMatrix(half, 32, 16);
    expect(hx).toBeCloseTo(178, 9);
    expect(hy).toBeCloseTo(108, 9);
  });

  it('zoom 1 = photo height fills the square; zoom scales about the photo centre', () => {
    const m = cropToMatrix(crop({}), 64, 32);
    expect(applyMatrix(m, 32, 0)[1]).toBeCloseTo(0, 9);
    expect(applyMatrix(m, 32, 32)[1]).toBeCloseTo(S, 9);
    const z = cropToMatrix(crop({ zoom: 2 }), 64, 32);
    expect(applyMatrix(z, 33, 16)[0]).toBeCloseTo(256 + 32, 9);
  });

  it('positive rotation turns the photo clockwise on screen', () => {
    const m = cropToMatrix(crop({ rotation: 90 }), 100, 100);
    const [x, y] = applyMatrix(m, 51, 50); // one px right of centre …
    expect(x).toBeCloseTo(256, 6);
    expect(y).toBeCloseTo(256 + 5.12, 6); // … ends up below the centre
    const inv = invertMatrix(m);
    const [bx, by] = applyMatrix(inv, x, y);
    expect(bx).toBeCloseTo(51, 9);
    expect(by).toBeCloseTo(50, 9);
  });

  it('renders the exact source pixels (bilinear at pixel centres) without the mask', () => {
    // 64×32 source, each pixel a unique colour; zoom 1 → 16 head px per source px.
    const src = blank(64, 32, (x, y) => [x * 4, y * 8, (x * 7 + y * 3) % 256]);
    const out = renderHeadRGBA(src, crop({}), S, { mask: false });
    expect(out.width).toBe(S);
    expect(out.height).toBe(S);
    for (const [sx, sy] of [[32, 16], [20, 3], [47, 28]] as const) {
      // Output pixel whose centre maps to the centre of source pixel (sx, sy).
      const ox = Math.floor(256 + (sx + 0.5 - 32) * 16);
      const oy = Math.floor(256 + (sy + 0.5 - 16) * 16);
      const [r, g, b, a] = px(out, ox, oy);
      expect([r, g, b, a]).toEqual([sx * 4, sy * 8, (sx * 7 + sy * 3) % 256, 255]);
    }
    // Shifted crop: the same source pixel moves by exactly the offset.
    const moved = renderHeadRGBA(src, crop({ x: 48, y: -32 }), S, { mask: false });
    expect(px(moved, 256 + 8 + 48, 256 + 8 - 32)).toEqual(px(out, 256 + 8, 256 + 8));
  });

  it('applies the head mask and the source alpha, and leaves outside-the-photo transparent', () => {
    const src = blank(50, 50, () => [200, 150, 120]);
    const head = renderHeadRGBA(src, crop({ zoom: 1.2 }), 128);
    expect(px(head, 64, 64)[3]).toBe(255);
    expect(px(head, 0, 0)[3]).toBe(0);
    expect(px(head, 127, 127)[3]).toBe(0);
    expect(px(head, 64, 127)[3]).toBe(0); // below the chin fade
    // Small photo, zoomed out: around it is transparent even inside the mask.
    const tiny = renderHeadRGBA(src, crop({ zoom: 0.25 }), 128, { mask: false });
    expect(px(tiny, 64, 64)[3]).toBe(255);
    expect(px(tiny, 64, 10)[3]).toBe(0);
    // Transparent source pixels stay transparent.
    const holed = blank(50, 50, (x) => (x < 25 ? null : [10, 20, 30]));
    const h2 = renderHeadRGBA(holed, crop({}), 128, { mask: false });
    expect(px(h2, 30, 64)[3]).toBe(0);
    expect(px(h2, 100, 64)).toEqual([10, 20, 30, 255]);
  });

  it('the face mask shape is tighter than the hair shape', () => {
    const src = blank(50, 50, () => [200, 150, 120]);
    const hair = renderHeadRGBA(src, crop({}), 128, { maskShape: maskShapeFor(true) });
    const face = renderHeadRGBA(src, crop({}), 128, { maskShape: maskShapeFor(false) });
    const sum = (img: RgbaImage) => img.data.reduce((s, v, i) => (i % 4 === 3 ? s + v : s), 0);
    expect(sum(face)).toBeLessThan(sum(hair) * 0.9);
    expect(px(hair, 8, 52)[3]).toBeGreaterThan(200); // hair zone beside the temples
    expect(px(face, 8, 52)[3]).toBe(0);
  });

  it('is deterministic', () => {
    const src = person(() => WALL, 5);
    const c = crop({ zoom: 1.7, x: 12, y: 150, rotation: -8 });
    const a = renderHeadRGBA(src, c, 200);
    const b = renderHeadRGBA(src, c, 200);
    expect(Buffer.from(a.data).equals(Buffer.from(b.data))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Head mask
// ---------------------------------------------------------------------------

describe('headMask', () => {
  it.each(HEAD_MASK_SHAPES)('%s: alpha never increases along rays from the centre', (shape) => {
    const [cx, cy] = HEAD_MASK.center;
    for (let k = 0; k < 72; k++) {
      const th = (k / 72) * Math.PI * 2;
      let prev = headMaskAlpha(cx, cy, shape);
      expect(prev).toBe(1);
      for (let s = 1; s <= 200; s++) {
        const r = (s / 200) * 0.75;
        const a = headMaskAlpha(cx + Math.cos(th) * r, cy + Math.sin(th) * r, shape);
        expect(a).toBeLessThanOrEqual(prev + 1e-12);
        expect(a).toBeGreaterThanOrEqual(0);
        prev = a;
      }
    }
  });

  it.each(HEAD_MASK_SHAPES)('%s: clear corners, edges and below the chin; full face', (shape) => {
    for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.995], [0.002, 0.5], [0.998, 0.5]] as const) {
      expect(headMaskAlpha(u, v, shape)).toBe(0);
    }
    // The face itself (between hat line and chin, ±face width) is fully kept.
    for (const [u, v] of [[0.5, 0.35], [0.3, 0.55], [0.7, 0.55], [0.5, HEAD_IMAGE.chinLine], [0.4, 0.85]] as const) {
      expect(headMaskAlpha(u, v, shape)).toBeGreaterThan(0.99);
    }
    // Fades vertically through the chin band.
    expect(headMaskAlpha(0.5, HEAD_MASK.chinFadeStart, shape)).toBeGreaterThan(0.99);
    expect(headMaskAlpha(0.5, HEAD_MASK.chinFadeEnd, shape)).toBe(0);
  });

  it('the hair shape keeps the full hair width and long hair beside the jaw', () => {
    expect(headMaskAlpha(0.08, 0.4)).toBeGreaterThan(0.95);
    expect(headMaskAlpha(0.92, 0.4)).toBeGreaterThan(0.95);
    expect(headMaskAlpha(0.5, 0.04)).toBeGreaterThan(0.5);
    expect(headMaskAlpha(0.15, 0.78)).toBeGreaterThan(0.9);
    expect(headMaskAlpha(0.03, 0.95)).toBe(0); // shoulder corner
  });

  it('is symmetric about the centre line', () => {
    for (const shape of HEAD_MASK_SHAPES) {
      for (let i = 0; i < 50; i++) {
        const u = 0.02 + (i % 10) * 0.05;
        const v = 0.05 + Math.floor(i / 10) * 0.2;
        expect(headMaskAlpha(u, v, shape)).toBeCloseTo(headMaskAlpha(1 - u, v, shape), 2);
      }
    }
  });

  it('alpha map, mask image and SVG path agree in size and form', () => {
    const map = headMaskAlphaMap(64);
    expect(map.length).toBe(64 * 64);
    expect(headMaskAlphaMap(64)).toBe(map); // cached
    const img = headMaskImage(64, 'face');
    expect(img.data.length).toBe(64 * 64 * 4);
    expect(img.data[(32 * 64 + 32) * 4 + 3]).toBe(255);
    expect(img.data[3]).toBe(0);
    for (const shape of HEAD_MASK_SHAPES) {
      const path = headMaskPath(512, shape);
      expect(path.startsWith('M ')).toBe(true);
      expect(path.endsWith('Z')).toBe(true);
      expect(path.match(/C /g)?.length).toBe(HEAD_MASK_OUTLINES[shape].length);
      const nums = path.match(/-?\d+(\.\d+)?/g)!.map(Number);
      expect(Math.min(...nums)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...nums)).toBeLessThanOrEqual(512);
    }
  });
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

describe('downscaleRGBA / clampCrop', () => {
  it('shrinks to the max side with area averaging, without darkening transparent edges', () => {
    const img = blank(200, 100, (x, y) => ((x + y) % 2 ? [255, 0, 0] : null));
    const out = downscaleRGBA(img, 50);
    expect([out.width, out.height]).toEqual([50, 25]);
    const p = px(out, 10, 10);
    expect(p[0]).toBe(255);
    expect(p[1]).toBe(0);
    expect(Math.abs(p[3] - 128)).toBeLessThanOrEqual(1);
    const same = downscaleRGBA(img, 1024);
    expect([same.width, same.height]).toEqual([200, 100]);
    expect(same.data).not.toBe(img.data);
  });

  it('clamps crops into CAST_CROP_LIMITS and repairs non-finite values', () => {
    expect(clampCrop({ zoom: 99, x: -1e6, y: 1e6, rotation: 400 })).toEqual({
      zoom: CAST_CROP_LIMITS.zoom.max,
      x: CAST_CROP_LIMITS.offset.min,
      y: CAST_CROP_LIMITS.offset.max,
      rotation: CAST_CROP_LIMITS.rotation.max,
    });
    expect(clampCrop({ zoom: Number.NaN, x: Infinity, y: 3, rotation: Number.NaN })).toEqual({ zoom: 1, x: 0, y: 3, rotation: 0 });
  });
});
