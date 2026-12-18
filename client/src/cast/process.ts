/**
 * Christmas cast photo processing — pure functions over plain RGBA buffers (no DOM), so the exact
 * same code runs in the browser editor (on ImageData) and in node tests / scripts.
 *
 *   const small = downscaleRGBA(imageData, SOURCE_MAX_SIDE);       // ≤ 1024 px source
 *   const bg = removePlainBackground(small);                       // { rgba, confident, … }
 *   const removeBackground = bg.confident;                          // editor default (host can toggle)
 *   const source = removeBackground ? bg.rgba : small;              // upload this as the "source"
 *   const crop = suggestCrop(source.data, source.width, source.height);
 *   const head = renderHeadRGBA(source, crop, HEAD_IMAGE.size, { maskShape: maskShapeFor(removeBackground) });
 *
 * Re-running removePlainBackground on an already cut-out source keeps it unchanged, and suggestCrop on it
 * gives the same crop (idempotent), so re-editing a saved source is safe.
 *
 * IMAGE FORMAT: { data, width, height } with data = row-major RGBA, 4 bytes per pixel, straight
 * (non-premultiplied) alpha — exactly ImageData's layout, so ctx.getImageData() results can be passed
 * in and results can go straight into new ImageData(result.data, result.width, result.height).
 *
 * CROP SEMANTICS (CastCrop in shared/cast.ts) — how a source photo of W×H px is placed into the head
 * square of S px (S = HEAD_IMAGE.size = 512 for the saved PNG; any other output size N scales the
 * offsets by k = N / 512 so a crop looks identical at every size):
 *
 *   scale  s = zoom · N / H            (zoom 1 = the photo's HEIGHT exactly fills the square)
 *   θ      = rotation in degrees, positive = clockwise on screen (y points down)
 *   1. move the photo so its centre (W/2, H/2) is at the origin
 *   2. scale by s, 3. rotate by θ
 *   4. move the origin to (N/2 + x·k, N/2 + y·k)  → x, y = where the photo centre lands, relative to
 *      the square's centre, in 512-px head units (+x right, +y down).
 *
 *   As a 2D affine matrix (canvas / DOMMatrix order, maps source px → head px):
 *     X = a·sx + c·sy + e,  Y = b·sx + d·sy + f
 *     a = s·cosθ, b = s·sinθ, c = −s·sinθ, d = s·cosθ,
 *     e = N/2 + x·k − (a·W/2 + c·H/2),  f = N/2 + y·k − (b·W/2 + d·H/2)
 *   cropToMatrix() returns exactly this. Canvas equivalent of renderHeadRGBA():
 *     ctx.setTransform(m.a, m.b, m.c, m.d, m.e, m.f); ctx.drawImage(sourceCanvas, 0, 0);
 *     ctx.setTransform(1, 0, 0, 1, 0, 0);
 *     ctx.globalCompositeOperation = 'destination-in'; ctx.drawImage(maskCanvas, 0, 0);
 *   with maskCanvas holding headMaskImage(N) (headMask.ts). Pixel convention (same as canvas): source
 *   pixel (i, j) covers [i, i+1] × [j, j+1]; output pixel (x, y) is sampled at its centre (x+.5, y+.5).
 *
 * PLAIN-BACKGROUND REMOVAL (removePlainBackground), no ML:
 *  1. fit a smooth background colour model (quadratic in x/y — copes with vignetting and light
 *     gradients) to the image border, with outlier rejection (shoulders usually touch the bottom edge);
 *  2. flood-fill from every border pixel that matches it (redmean colour distance on a 3×3-blurred copy).
 *     Each filled pixel carries a slowly adapting reference colour, so the fill follows the wall
 *     darkening towards the person (soft shadow / light falloff) yet stops at real edges;
 *  3. everything not reached is kept — light pixels enclosed by the subject (eye whites, glasses glare,
 *     teeth) stay; specks are dropped;
 *  4. edge matting in a thin band: alpha = projection of the pixel colour between the local wall colour
 *     and the clean interior colour, the colour itself replaced by that interior colour, within a
 *     1–3 px feather — so no light halo survives on dark backgrounds.
 *  confident = false when the border isn't a plain background (busy scene, two-tone, mostly covered) or
 *  the result looks implausible; the editor should then default removal OFF and rely on the head mask
 *  (maskShape 'face') only. Cream/white clothing on a white wall may be partly removed too — harmless,
 *  the head mask drops everything below the chin anyway.
 *
 * AUTO CROP (suggestCrop / findHeadLandmarks): face = the largest plausible skin-tone blob; chin = where
 * the jaw's narrowing stops in its width profile, averaged with the under-chin shadow edge; hairline =
 * top of hair + 22 % of (chin − top of hair) (falls back to face-width proportions without a
 * silhouette); centre = the face blob's axis (long hair doesn't pull it sideways). Alpha-only input uses
 * the silhouette and average head proportions; with nothing to go on, a centred-portrait default.
 */
import { CAST_CROP_LIMITS, HEAD_IMAGE, type CastCrop } from '../../../shared/cast.ts';
import { headMaskAlphaMap, type HeadMaskShape } from './headMask.ts';

/** Straight-alpha RGBA image (ImageData layout). */
export interface RgbaImage {
  data: Uint8ClampedArray<ArrayBuffer>;
  width: number;
  height: number;
}

/** Anything with ImageData's layout (ImageData, a pngjs Buffer wrapper, a test fixture…). */
export interface RgbaImageLike {
  readonly data: ArrayLike<number>;
  readonly width: number;
  readonly height: number;
}

/** 2D affine matrix in canvas / DOMMatrix order: X = a·x + c·y + e, Y = b·x + d·y + f. */
export interface Matrix2D {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

/** Longest side of the stored source photo. */
export const SOURCE_MAX_SIDE = 1024;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** "Redmean" perceptual-ish colour distance, scaled to roughly 0..255. */
export function colorDistance(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  const rm = (r1 + r2) / 2;
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt((2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db) / 3;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = values.slice().sort((p, q) => p - q);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function assertImage(img: RgbaImageLike): void {
  const { width, height, data } = img;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError('image width/height must be positive integers');
  }
  if (data.length < width * height * 4) throw new RangeError('image data is shorter than width × height × 4');
}

/** Clamp a crop into CAST_CROP_LIMITS (non-finite values fall back to the default crop's). */
export function clampCrop(crop: CastCrop): CastCrop {
  const fin = (v: number, d: number) => (Number.isFinite(v) ? v : d);
  const L = CAST_CROP_LIMITS;
  return {
    zoom: clamp(fin(crop.zoom, 1), L.zoom.min, L.zoom.max),
    x: clamp(fin(crop.x, 0), L.offset.min, L.offset.max),
    y: clamp(fin(crop.y, 0), L.offset.min, L.offset.max),
    rotation: clamp(fin(crop.rotation, 0), L.rotation.min, L.rotation.max),
  };
}

// ---------------------------------------------------------------------------
// Transform
// ---------------------------------------------------------------------------

/** The source-px → head-px matrix for a crop (see CROP SEMANTICS at the top of this file). */
export function cropToMatrix(crop: CastCrop, srcWidth: number, srcHeight: number, size: number = HEAD_IMAGE.size): Matrix2D {
  const k = size / HEAD_IMAGE.size;
  const s = (crop.zoom * size) / srcHeight;
  const th = (crop.rotation * Math.PI) / 180;
  const cos = Math.cos(th);
  const sin = Math.sin(th);
  const a = s * cos;
  const b = s * sin;
  const c = -s * sin;
  const d = s * cos;
  const e = size / 2 + crop.x * k - (a * srcWidth / 2 + c * srcHeight / 2);
  const f = size / 2 + crop.y * k - (b * srcWidth / 2 + d * srcHeight / 2);
  return { a, b, c, d, e, f };
}

export function applyMatrix(m: Matrix2D, x: number, y: number): [number, number] {
  return [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f];
}

export function invertMatrix(m: Matrix2D): Matrix2D {
  const det = m.a * m.d - m.b * m.c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) throw new RangeError('matrix is not invertible');
  const a = m.d / det;
  const b = -m.b / det;
  const c = -m.c / det;
  const d = m.a / det;
  return { a, b, c, d, e: -(a * m.e + c * m.f), f: -(b * m.e + d * m.f) };
}

// ---------------------------------------------------------------------------
// Resampling
// ---------------------------------------------------------------------------

/**
 * Area-averaging (box filter) downscale so the longest side is ≤ maxSide, premultiplied so transparent
 * pixels don't darken edges. Streams the source row by row and only allocates the output-sized
 * accumulator (a 12 MP phone photo doesn't need a full-size float copy). Returns a copy at the same
 * size when already small enough. For huge photos the editor may still let the canvas do a first,
 * cheaper downscale.
 */
export function downscaleRGBA(img: RgbaImageLike, maxSide: number = SOURCE_MAX_SIDE): RgbaImage {
  assertImage(img);
  const { width: w, height: h, data: src } = img;
  const scale = Math.min(1, Math.max(1, maxSide) / Math.max(w, h));
  const nw = Math.max(1, Math.round(w * scale));
  const nh = Math.max(1, Math.round(h * scale));
  if (nw === w && nh === h) {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < data.length; i++) data[i] = src[i];
    return { data, width: w, height: h };
  }
  // Horizontal taps: for output column j, source columns tapStart[j] … with weights (sum = 1).
  const rx = w / nw;
  const tapStart = new Int32Array(nw);
  const tapCount = new Int32Array(nw);
  const tapW: number[] = [];
  const tapOffset = new Int32Array(nw);
  for (let j = 0; j < nw; j++) {
    const s0 = j * rx;
    const s1 = (j + 1) * rx;
    const i0 = Math.floor(s0);
    const i1 = Math.min(w, Math.ceil(s1));
    tapStart[j] = i0;
    tapCount[j] = i1 - i0;
    tapOffset[j] = tapW.length;
    for (let i = i0; i < i1; i++) tapW.push((Math.min(s1, i + 1) - Math.max(s0, i)) / rx);
  }
  const ry = h / nh;
  const acc = new Float32Array(nw * nh * 4);
  const row = new Float32Array(nw * 4);
  for (let y = 0; y < h; y++) {
    // Premultiplied horizontal resample of this source row.
    const rowBase = y * w * 4;
    for (let j = 0; j < nw; j++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      const off = tapOffset[j];
      for (let k = 0; k < tapCount[j]; k++) {
        const o = rowBase + (tapStart[j] + k) * 4;
        const wa = tapW[off + k] * src[o + 3];
        r += src[o] * wa;
        g += src[o + 1] * wa;
        b += src[o + 2] * wa;
        a += wa;
      }
      row[j * 4] = r;
      row[j * 4 + 1] = g;
      row[j * 4 + 2] = b;
      row[j * 4 + 3] = a;
    }
    // Spread it over the (one or two) output rows this source row overlaps.
    const j0 = Math.floor(y / ry);
    const j1 = Math.min(nh - 1, Math.floor((y + 1) / ry - 1e-9));
    for (let jy = j0; jy <= j1; jy++) {
      const wy = (Math.min(y + 1, (jy + 1) * ry) - Math.max(y, jy * ry)) / ry;
      if (wy <= 0) continue;
      const base = jy * nw * 4;
      for (let k = 0; k < nw * 4; k++) acc[base + k] += row[k] * wy;
    }
  }
  const data = new Uint8ClampedArray(nw * nh * 4);
  for (let i = 0; i < nw * nh; i++) {
    const o = i * 4;
    const al = acc[o + 3];
    data[o + 3] = Math.round(al);
    if (al > 0.5) {
      data[o] = Math.round(acc[o] / al);
      data[o + 1] = Math.round(acc[o + 1] / al);
      data[o + 2] = Math.round(acc[o + 2] / al);
    }
  }
  return { data, width: nw, height: nh };
}

// ---------------------------------------------------------------------------
// Plain-background removal
// ---------------------------------------------------------------------------

export interface BackgroundRemovalOptions {
  /** Colour tolerance (redmean distance, ~0..255) for the flood fill. Default: adaptive 14..36. */
  tolerance?: number;
  /** Width of the soft alpha edge, px (0..4). Default 2. */
  featherPx?: number;
  /** How far the edge is pulled inward, px (0..3) — drops the antialiased rim. Default 0.5. */
  erodePx?: number;
}

export interface BackgroundRemovalResult {
  /** Copy of the input with the background made transparent and soft, halo-free edges. */
  rgba: RgbaImage;
  /** The new alpha channel alone (width × height). */
  alpha: Uint8ClampedArray<ArrayBuffer>;
  /** Fraction of pixels removed (alpha < 128). */
  backgroundCoverage: number;
  /** false when the border isn't a plain background (or the result looks implausible). */
  confident: boolean;
  /** Mean estimated background colour. */
  background: { r: number; g: number; b: number };
  /** Robust colour spread of the background along the border (redmean units). */
  borderSpread: number;
  /** Fraction of border pixels that match the background model. */
  borderInlierFraction: number;
  /** Tolerance actually used for the flood fill. */
  tolerance: number;
}

const BG_TERMS = 6;

/** Quadratic colour model terms at normalised (nx, ny) ∈ [-1, 1]. */
function bgTerms(nx: number, ny: number, out: Float64Array): void {
  out[0] = 1;
  out[1] = nx;
  out[2] = ny;
  out[3] = nx * nx;
  out[4] = nx * ny;
  out[5] = ny * ny;
}

/** Solve the (small, symmetric positive) linear system A·X = B for 3 right-hand sides in place. */
function solve(A: Float64Array, B: Float64Array, n: number): Float64Array | null {
  const M = A.slice();
  const R = B.slice();
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r * n + col]) > Math.abs(M[piv * n + col])) piv = r;
    if (Math.abs(M[piv * n + col]) < 1e-12) return null;
    if (piv !== col) {
      for (let k = 0; k < n; k++) [M[col * n + k], M[piv * n + k]] = [M[piv * n + k], M[col * n + k]];
      for (let k = 0; k < 3; k++) [R[col * 3 + k], R[piv * 3 + k]] = [R[piv * 3 + k], R[col * 3 + k]];
    }
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const fct = M[r * n + col] / M[col * n + col];
      if (fct === 0) continue;
      for (let k = col; k < n; k++) M[r * n + k] -= fct * M[col * n + k];
      for (let k = 0; k < 3; k++) R[r * 3 + k] -= fct * R[col * 3 + k];
    }
  }
  const X = new Float64Array(n * 3);
  for (let r = 0; r < n; r++) for (let k = 0; k < 3; k++) X[r * 3 + k] = R[r * 3 + k] / M[r * n + r];
  return X;
}

interface BorderSamples {
  nx: Float64Array;
  ny: Float64Array;
  rgb: Float64Array;
  upper: Uint8Array;
  count: number;
}

function collectBorder(img: RgbaImageLike, smooth: Float32Array): BorderSamples {
  const { width: w, height: h, data } = img;
  const band = Math.max(1, Math.round(Math.min(w, h) / 100));
  const perimeter = 2 * (w + h);
  const step = Math.max(1, Math.floor((perimeter * band) / 6000));
  const xs: number[] = [];
  const ys: number[] = [];
  let k = 0;
  for (let y = 0; y < h; y++) {
    const edgeY = y < band || y >= h - band;
    for (let x = 0; x < w; x++) {
      if (!edgeY && x >= band && x < w - band) {
        x = w - band - 1; // jump to the right band
        continue;
      }
      if (k++ % step !== 0) continue;
      if (data[(y * w + x) * 4 + 3] < 128) continue; // already transparent: not a colour sample
      xs.push(x);
      ys.push(y);
    }
  }
  const n = xs.length;
  const s: BorderSamples = {
    nx: new Float64Array(n),
    ny: new Float64Array(n),
    rgb: new Float64Array(n * 3),
    upper: new Uint8Array(n),
    count: n,
  };
  for (let i = 0; i < n; i++) {
    const x = xs[i];
    const y = ys[i];
    s.nx[i] = ((x + 0.5) / w) * 2 - 1;
    s.ny[i] = ((y + 0.5) / h) * 2 - 1;
    const p = (y * w + x) * 3;
    s.rgb[i * 3] = smooth[p];
    s.rgb[i * 3 + 1] = smooth[p + 1];
    s.rgb[i * 3 + 2] = smooth[p + 2];
    // Top edge + the upper 60 % of the sides: in a portrait this should all be background.
    s.upper[i] = y < h * 0.6 ? 1 : 0;
  }
  return s;
}

/** 3×3 box-blurred RGB (float, 3 per pixel) — calms JPEG noise before colour comparisons. */
function blurRGB(img: RgbaImageLike): Float32Array {
  const { width: w, height: h, data } = img;
  const tmp = new Float32Array(w * h * 3);
  const out = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const x0 = x > 0 ? x - 1 : x;
      const x1 = x < w - 1 ? x + 1 : x;
      const o = (y * w + x) * 3;
      for (let c = 0; c < 3; c++) {
        tmp[o + c] = (data[(y * w + x0) * 4 + c] + data[(y * w + x) * 4 + c] + data[(y * w + x1) * 4 + c]) / 3;
      }
    }
  }
  for (let y = 0; y < h; y++) {
    const y0 = y > 0 ? y - 1 : y;
    const y1 = y < h - 1 ? y + 1 : y;
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 3;
      for (let c = 0; c < 3; c++) {
        out[o + c] = (tmp[(y0 * w + x) * 3 + c] + tmp[o + c] + tmp[(y1 * w + x) * 3 + c]) / 3;
      }
    }
  }
  return out;
}

interface BgFit {
  coef: Float64Array; // BG_TERMS × 3
  inlierFraction: number;
  upperInlierFraction: number;
  spread: number;
  mean: [number, number, number];
}

function fitBackground(s: BorderSamples): BgFit {
  const n = s.count;
  const coef = new Float64Array(BG_TERMS * 3);
  const resid = new Float64Array(n);
  const inl = new Uint8Array(n);
  const t = new Float64Array(BG_TERMS);
  // Start from the per-channel median (constant model) — robust when the person covers part of the border.
  for (let c = 0; c < 3; c++) {
    const vals: number[] = [];
    for (let i = 0; i < n; i++) vals.push(s.rgb[i * 3 + c]);
    coef[c] = median(vals);
  }
  const evalResiduals = () => {
    for (let i = 0; i < n; i++) {
      bgTerms(s.nx[i], s.ny[i], t);
      let r = 0;
      let g = 0;
      let b = 0;
      for (let k = 0; k < BG_TERMS; k++) {
        r += coef[k * 3] * t[k];
        g += coef[k * 3 + 1] * t[k];
        b += coef[k * 3 + 2] * t[k];
      }
      resid[i] = colorDistance(s.rgb[i * 3], s.rgb[i * 3 + 1], s.rgb[i * 3 + 2], r, g, b);
    }
  };
  let thr = 40;
  let spread = 0;
  evalResiduals();
  for (let i = 0; i < n; i++) inl[i] = 1;
  for (let iter = 0; iter < 6; iter++) {
    const kept: number[] = [];
    for (let i = 0; i < n; i++) if (inl[i]) kept.push(resid[i]);
    spread = Math.max(0.5, 1.4826 * median(kept));
    thr = clamp(3 * spread + 4, 6, 40);
    let count = 0;
    for (let i = 0; i < n; i++) {
      inl[i] = resid[i] < thr ? 1 : 0;
      count += inl[i];
    }
    if (count < 12) break;
    // Weighted least squares with a little ridge on the non-constant terms (keeps it smooth/stable).
    const A = new Float64Array(BG_TERMS * BG_TERMS);
    const B = new Float64Array(BG_TERMS * 3);
    for (let i = 0; i < n; i++) {
      if (!inl[i]) continue;
      bgTerms(s.nx[i], s.ny[i], t);
      for (let p = 0; p < BG_TERMS; p++) {
        for (let q = 0; q < BG_TERMS; q++) A[p * BG_TERMS + q] += t[p] * t[q];
        for (let c = 0; c < 3; c++) B[p * 3 + c] += t[p] * s.rgb[i * 3 + c];
      }
    }
    const ridge = 0.02 * count;
    for (let p = 1; p < BG_TERMS; p++) A[p * BG_TERMS + p] += ridge;
    const X = solve(A, B, BG_TERMS);
    if (!X) break;
    coef.set(X);
    evalResiduals();
  }
  let inCount = 0;
  let upTotal = 0;
  let upIn = 0;
  const kept: number[] = [];
  const mean: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const ok = resid[i] < thr;
    if (ok) {
      inCount++;
      kept.push(resid[i]);
      for (let c = 0; c < 3; c++) mean[c] += s.rgb[i * 3 + c];
    }
    if (s.upper[i]) {
      upTotal++;
      if (ok) upIn++;
    }
  }
  if (inCount) for (let c = 0; c < 3; c++) mean[c] /= inCount;
  return {
    coef,
    inlierFraction: n ? inCount / n : 0,
    upperInlierFraction: upTotal ? upIn / upTotal : 0,
    spread: Math.max(0.5, 1.4826 * median(kept)),
    mean,
  };
}

/** Chamfer (3-4) distance, in px, from every `inside` pixel to the nearest non-inside one (0 outside). */
function chamferDistance(inside: Uint8Array, w: number, h: number, cap: number): Float32Array {
  const INF = cap * 3 + 4;
  const d = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) d[i] = inside[i] ? INF : 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!d[i]) continue;
      let v = d[i];
      if (x > 0) v = Math.min(v, d[i - 1] + 3);
      if (y > 0) {
        v = Math.min(v, d[i - w] + 3);
        if (x > 0) v = Math.min(v, d[i - w - 1] + 4);
        if (x < w - 1) v = Math.min(v, d[i - w + 1] + 4);
      }
      d[i] = v;
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (!d[i]) continue;
      let v = d[i];
      if (x < w - 1) v = Math.min(v, d[i + 1] + 3);
      if (y < h - 1) {
        v = Math.min(v, d[i + w] + 3);
        if (x < w - 1) v = Math.min(v, d[i + w + 1] + 4);
        if (x > 0) v = Math.min(v, d[i + w - 1] + 4);
      }
      d[i] = v;
    }
  }
  for (let i = 0; i < w * h; i++) d[i] = Math.min(d[i], INF) / 3;
  return d;
}

/** Label 8-connected components of `mask`; returns labels (0 = background) and areas (index = label). */
function labelComponents(mask: Uint8Array, w: number, h: number): { labels: Int32Array; areas: number[] } {
  const labels = new Int32Array(w * h);
  const areas: number[] = [0];
  const stack = new Int32Array(w * h);
  let next = 1;
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || labels[start]) continue;
    let sp = 0;
    stack[sp++] = start;
    labels[start] = next;
    let area = 0;
    while (sp > 0) {
      const p = stack[--sp];
      area++;
      const x = p % w;
      const y = (p - x) / w;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if ((dx === 0 && dy === 0) || xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (mask[q] && !labels[q]) {
            labels[q] = next;
            stack[sp++] = q;
          }
        }
      }
    }
    areas.push(area);
    next++;
  }
  return { labels, areas };
}

/**
 * Spread colours from `known` pixels into neighbouring `target` pixels, one ring per iteration
 * (8-neighbour weighted average of already-known neighbours). Updates colors/known in place.
 */
function bleedColors(known: Uint8Array, colors: Float32Array, target: Uint8Array, w: number, h: number, maxIter: number): void {
  let pending: number[] = [];
  for (let i = 0; i < w * h; i++) if (target[i] && !known[i]) pending.push(i);
  for (let iter = 0; iter < maxIter && pending.length; iter++) {
    const fixed: number[] = [];
    const cols: number[] = [];
    const rest: number[] = [];
    for (const p of pending) {
      const x = p % w;
      const y = (p - x) / w;
      let r = 0;
      let g = 0;
      let b = 0;
      let wsum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if ((dx === 0 && dy === 0) || xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (!known[q]) continue;
          const wt = dx === 0 || dy === 0 ? 1 : 0.7;
          r += colors[q * 3] * wt;
          g += colors[q * 3 + 1] * wt;
          b += colors[q * 3 + 2] * wt;
          wsum += wt;
        }
      }
      if (wsum > 0) {
        fixed.push(p);
        cols.push(r / wsum, g / wsum, b / wsum);
      } else rest.push(p);
    }
    if (!fixed.length) break;
    for (let k = 0; k < fixed.length; k++) {
      const o = fixed[k] * 3;
      colors[o] = cols[k * 3];
      colors[o + 1] = cols[k * 3 + 1];
      colors[o + 2] = cols[k * 3 + 2];
      known[fixed[k]] = 1;
    }
    pending = rest;
  }
}

/**
 * Remove a plain / uniform background (white, grey, a light gradient…). See the header comment.
 * Pixels that are already transparent in the input stay transparent.
 */
export function removePlainBackground(img: RgbaImageLike, opts: BackgroundRemovalOptions = {}): BackgroundRemovalResult {
  assertImage(img);
  const { width: w, height: h, data: src } = img;
  const N = w * h;
  const smooth = blurRGB(img);
  const samples = collectBorder(img, smooth);

  // Already cut out (transparent border): keep the existing alpha.
  let borderTransparent = 0;
  let borderTotal = 0;
  for (let x = 0; x < w; x++) {
    for (const y of [0, h - 1]) {
      borderTotal++;
      if (src[(y * w + x) * 4 + 3] < 128) borderTransparent++;
    }
  }
  for (let y = 1; y < h - 1; y++) {
    for (const x of [0, w - 1]) {
      borderTotal++;
      if (src[(y * w + x) * 4 + 3] < 128) borderTransparent++;
    }
  }
  if (samples.count < 12 || borderTransparent / borderTotal > 0.5) {
    const data = new Uint8ClampedArray(N * 4);
    const alpha = new Uint8ClampedArray(N);
    let removed = 0;
    for (let i = 0; i < N * 4; i++) data[i] = src[i];
    for (let i = 0; i < N; i++) {
      alpha[i] = src[i * 4 + 3];
      if (alpha[i] < 128) removed++;
    }
    const coverage = removed / N;
    return {
      rgba: { data, width: w, height: h },
      alpha,
      backgroundCoverage: coverage,
      confident: borderTransparent / borderTotal > 0.5 && coverage < 0.97,
      background: { r: 255, g: 255, b: 255 },
      borderSpread: 0,
      borderInlierFraction: borderTransparent / borderTotal,
      tolerance: 0,
    };
  }

  const fit = fitBackground(samples);
  const tol = clamp(opts.tolerance ?? clamp(12 + 3 * fit.spread, 14, 36), 1, 255);
  const feather = clamp(opts.featherPx ?? 2, 0, 4);
  const erode = clamp(opts.erodePx ?? 0.5, 0, 3);

  // Distance of every pixel to the background model at its position (transparent input = background).
  const modelDist = new Float32Array(N);
  const t = new Float64Array(BG_TERMS);
  const coef = fit.coef;
  for (let y = 0; y < h; y++) {
    const ny = ((y + 0.5) / h) * 2 - 1;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (src[i * 4 + 3] < 128) continue;
      bgTerms(((x + 0.5) / w) * 2 - 1, ny, t);
      let r = 0;
      let g = 0;
      let b = 0;
      for (let k = 0; k < BG_TERMS; k++) {
        r += coef[k * 3] * t[k];
        g += coef[k * 3 + 1] * t[k];
        b += coef[k * 3 + 2] * t[k];
      }
      const o = i * 3;
      modelDist[i] = colorDistance(smooth[o], smooth[o + 1], smooth[o + 2], r, g, b);
    }
  }

  // Flood fill (4-connected) from every border pixel that matches the model. Each filled pixel carries
  // a slowly adapting reference colour (moving average along the fill), so the fill follows gentle
  // lighting falloff / soft shadows on the wall but stops at real edges (a step of more than `tol`
  // against the reference). It may never drift further than `tolMax` from the global model.
  const tolMax = clamp(3 * tol, 40, 70);
  const ADAPT = 0.1;
  const bg = new Uint8Array(N);
  const ref = new Float32Array(N * 3);
  const queue = new Int32Array(N);
  let qh = 0;
  let qt = 0;
  const accept = (q: number, rr: number, rg: number, rb: number) => {
    bg[q] = 1;
    const o = q * 3;
    ref[o] = rr + ADAPT * (smooth[o] - rr);
    ref[o + 1] = rg + ADAPT * (smooth[o + 1] - rg);
    ref[o + 2] = rb + ADAPT * (smooth[o + 2] - rb);
    queue[qt++] = q;
  };
  const seed = (i: number) => {
    if (bg[i]) return;
    if (src[i * 4 + 3] < 128 || modelDist[i] < tol) {
      const o = i * 3;
      accept(i, smooth[o], smooth[o + 1], smooth[o + 2]);
    }
  };
  for (let x = 0; x < w; x++) {
    seed(x);
    seed((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    seed(y * w);
    seed(y * w + w - 1);
  }
  const grow = (p: number, q: number) => {
    if (bg[q]) return;
    const po = p * 3;
    const rr = ref[po];
    const rg = ref[po + 1];
    const rb = ref[po + 2];
    if (src[q * 4 + 3] < 128) {
      accept(q, rr, rg, rb);
      return;
    }
    if (modelDist[q] >= tolMax) return;
    const o = q * 3;
    if (colorDistance(smooth[o], smooth[o + 1], smooth[o + 2], rr, rg, rb) < tol) accept(q, rr, rg, rb);
  };
  while (qh < qt) {
    const p = queue[qh++];
    const x = p % w;
    if (x > 0) grow(p, p - 1);
    if (x < w - 1) grow(p, p + 1);
    if (p >= w) grow(p, p - w);
    if (p < N - w) grow(p, p + w);
  }

  // Foreground = everything not reached; drop specks (small islands far from the subject).
  const fg = new Uint8Array(N);
  for (let i = 0; i < N; i++) fg[i] = bg[i] ? 0 : 1;
  const { labels, areas } = labelComponents(fg, w, h);
  let largest = 0;
  for (let l = 1; l < areas.length; l++) largest = Math.max(largest, areas[l]);
  const minArea = Math.max(16, N * 0.0005, largest * 0.02);
  for (let i = 0; i < N; i++) if (fg[i] && areas[labels[i]] < minArea) fg[i] = 0;

  // Edge blur grows with resolution (a 1024 px photo has wider transitions than a 512 px one).
  const DEEP = clamp(Math.min(w, h) / 170, 3.5, 7);

  // Signed distance to the edge (px): + inside the foreground, − in the background.
  const cap = Math.ceil(Math.max(DEEP, feather + erode) + 4);
  const dIn = chamferDistance(fg, w, h, cap);
  const bgMask = new Uint8Array(N);
  for (let i = 0; i < N; i++) bgMask[i] = fg[i] ? 0 : 1;
  const dOut = chamferDistance(bgMask, w, h, cap);

  const sd = new Float32Array(N);
  for (let i = 0; i < N; i++) sd[i] = fg[i] ? dIn[i] - 0.5 : -(dOut[i] - 0.5);

  // Edge matting. The photo's own edge is a few px of foreground/background mix (light rim on hair).
  // Within a narrow band: F = clean interior colour bled outward from ≥ DEEP px inside, B = the local
  // background colour (the fill's adaptive reference) bled inward; alpha = projection of the pixel's
  // colour onto the B→F line, and the pixel takes colour F — so no background tint (halo) survives.
  // Where F and B are too similar to tell apart, the geometric soft edge alone decides.
  const fgCol = new Float32Array(N * 3);
  const fgKnown = new Uint8Array(N);
  const bgCol = new Float32Array(N * 3);
  const bgKnown = new Uint8Array(N);
  const band = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const o = i * 3;
    if (fg[i] && sd[i] >= DEEP) {
      fgKnown[i] = 1;
      fgCol[o] = src[i * 4];
      fgCol[o + 1] = src[i * 4 + 1];
      fgCol[o + 2] = src[i * 4 + 2];
    }
    if (!fg[i]) {
      bgKnown[i] = 1;
      bgCol[o] = ref[o];
      bgCol[o + 1] = ref[o + 1];
      bgCol[o + 2] = ref[o + 2];
    }
    if (sd[i] < DEEP && sd[i] > -feather - 1) band[i] = 1;
  }
  bleedColors(fgKnown, fgCol, band, w, h, Math.ceil(DEEP + feather) + 3);
  const fgBand = new Uint8Array(N);
  for (let i = 0; i < N; i++) fgBand[i] = band[i] && fg[i] ? 1 : 0;
  bleedColors(bgKnown, bgCol, fgBand, w, h, Math.ceil(DEEP) + 2);

  const data = new Uint8ClampedArray(N * 4);
  const alpha = new Uint8ClampedArray(N);
  let removed = 0;
  for (let i = 0; i < N; i++) {
    const o4 = i * 4;
    const o = i * 3;
    let a = feather > 0 ? smoothstep(-feather / 2, feather / 2, sd[i] - erode) : sd[i] - erode >= 0 ? 1 : 0;
    let r = src[o4];
    let g = src[o4 + 1];
    let b = src[o4 + 2];
    if (band[i] && fgKnown[i]) {
      if (fg[i] && bgKnown[i]) {
        const fr = fgCol[o] - bgCol[o];
        const fgg = fgCol[o + 1] - bgCol[o + 1];
        const fb = fgCol[o + 2] - bgCol[o + 2];
        const len2 = fr * fr + fgg * fgg + fb * fb;
        const contrast = colorDistance(fgCol[o], fgCol[o + 1], fgCol[o + 2], bgCol[o], bgCol[o + 1], bgCol[o + 2]);
        const wc = smoothstep(15, 45, contrast);
        if (wc > 0 && len2 > 1) {
          const proj = ((smooth[o] - bgCol[o]) * fr + (smooth[o + 1] - bgCol[o + 1]) * fgg + (smooth[o + 2] - bgCol[o + 2]) * fb) / len2;
          // Sharpen slightly: the 3×3 pre-blur widens the measured transition.
          const ac = smoothstep(0.08, 0.85, proj);
          a = Math.min(a, wc * ac + (1 - wc));
        }
      }
      r = fgCol[o];
      g = fgCol[o + 1];
      b = fgCol[o + 2];
    }
    const v = Math.round(a * src[o4 + 3]);
    alpha[i] = v;
    if (v < 128) removed++;
    if (v > 0) {
      data[o4] = Math.round(r);
      data[o4 + 1] = Math.round(g);
      data[o4 + 2] = Math.round(b);
      data[o4 + 3] = v;
    }
  }

  const coverage = removed / N;
  const confident =
    fit.inlierFraction >= 0.45 &&
    fit.upperInlierFraction >= 0.75 &&
    fit.spread <= 7 &&
    coverage >= 0.08 &&
    coverage <= 0.95;

  return {
    rgba: { data, width: w, height: h },
    alpha,
    backgroundCoverage: coverage,
    confident,
    background: { r: Math.round(fit.mean[0]), g: Math.round(fit.mean[1]), b: Math.round(fit.mean[2]) },
    borderSpread: fit.spread,
    borderInlierFraction: fit.inlierFraction,
    tolerance: tol,
  };
}

// ---------------------------------------------------------------------------
// Head rendering
// ---------------------------------------------------------------------------

export interface RenderHeadOptions {
  /** Multiply by the head-shaped mask (default true). false = just the transformed photo (previews). */
  mask?: boolean;
  /**
   * Mask outline: 'hair' (default, generous — use when the background was removed) or 'face' (tighter
   * oval — use when it wasn't, so less of the photo's backdrop shows). See maskShapeFor().
   */
  maskShape?: HeadMaskShape;
}

/** The mask shape that suits a head: generous when the background is gone, a tighter oval otherwise. */
export function maskShapeFor(removeBackground: boolean): HeadMaskShape {
  return removeBackground ? 'hair' : 'face';
}

/**
 * Render the square head image: the source placed per `crop` (cropToMatrix), bilinear-sampled
 * (supersampled when shrinking), times the head mask, times the source's own alpha.
 */
export function renderHeadRGBA(
  source: RgbaImageLike,
  crop: CastCrop,
  size: number = HEAD_IMAGE.size,
  opts: RenderHeadOptions = {},
): RgbaImage {
  assertImage(source);
  const n = Math.max(1, Math.round(size));
  const { width: sw, height: sh, data: src } = source;
  const m = cropToMatrix(crop, sw, sh, n);
  const inv = invertMatrix(m);
  const scale = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
  const ss = clamp(Math.ceil(1 / scale), 1, 4);
  const mask = opts.mask === false ? null : headMaskAlphaMap(n, opts.maskShape ?? 'hair');
  const out = new Uint8ClampedArray(n * n * 4);

  // Premultiplied bilinear tap at continuous source coords (pixel centres at +0.5); outside = transparent.
  const acc = new Float64Array(4);
  const tap = (fx: number, fy: number) => {
    const x = fx - 0.5;
    const y = fy - 0.5;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const tx = x - x0;
    const ty = y - y0;
    for (let j = 0; j < 2; j++) {
      const yy = y0 + j;
      if (yy < 0 || yy >= sh) continue;
      const wy = j ? ty : 1 - ty;
      for (let i = 0; i < 2; i++) {
        const xx = x0 + i;
        if (xx < 0 || xx >= sw) continue;
        const wgt = wy * (i ? tx : 1 - tx);
        if (wgt === 0) continue;
        const o = (yy * sw + xx) * 4;
        const al = (src[o + 3] / 255) * wgt;
        acc[0] += src[o] * al;
        acc[1] += src[o + 1] * al;
        acc[2] += src[o + 2] * al;
        acc[3] += al;
      }
    }
  };

  for (let oy = 0; oy < n; oy++) {
    for (let ox = 0; ox < n; ox++) {
      const mk = mask ? mask[oy * n + ox] : 1;
      if (mk <= 0) continue;
      acc[0] = acc[1] = acc[2] = acc[3] = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const px = ox + (sx + 0.5) / ss;
          const py = oy + (sy + 0.5) / ss;
          tap(inv.a * px + inv.c * py + inv.e, inv.b * px + inv.d * py + inv.f);
        }
      }
      const k = 1 / (ss * ss);
      const al = acc[3] * k;
      if (al <= 0) continue;
      const o = (oy * n + ox) * 4;
      out[o] = Math.round(acc[0] / acc[3]);
      out[o + 1] = Math.round(acc[1] / acc[3]);
      out[o + 2] = Math.round(acc[2] / acc[3]);
      out[o + 3] = Math.round(al * mk * 255);
    }
  }
  return { data: out, width: n, height: n };
}

// ---------------------------------------------------------------------------
// Auto crop
// ---------------------------------------------------------------------------

/** Where the head landmarks were found (source px) — returned by findHeadLandmarks for guides/tests. */
export interface HeadLandmarks {
  /** Top of the hair (top of the foreground), or null without a usable silhouette. */
  top: number | null;
  /** Estimated hairline / top of the forehead (goes on HEAD_IMAGE.hatLine). */
  hairline: number;
  /** Estimated bottom of the chin (goes on HEAD_IMAGE.chinLine). */
  chin: number;
  /** The face's vertical axis (goes on HEAD_IMAGE.centerX). */
  centerX: number;
  /** Widest face (skin) width, or the head silhouette width when no face was found. */
  faceWidth: number;
  /** How the landmarks were found: 'face' (skin + silhouette), 'silhouette' (alpha only) or 'default'. */
  method: 'face' | 'silhouette' | 'default';
}

/** Fraction of (chin − top of hair) above the hairline (hair volume on top; average adult). */
const HAIR_ABOVE_HAIRLINE = 0.22;
/** (top of hair → chin) / head silhouette width, used when no face could be found. */
const HEAD_HEIGHT_PER_WIDTH = 1.15;
/** Allowed (chin − hairline) / face width range (sanity clamp). */
const FACE_RATIO_MIN = 0.85;
const FACE_RATIO_MAX = 1.5;

/** Broad skin-tone test (YCbCr chroma box + RGB order); spatial filtering does the rest. */
function isSkin(r: number, g: number, b: number): boolean {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  return y > 45 && cr >= 135 && cr <= 180 && cb >= 77 && cb <= 130 && r > g && r > b;
}

/** Majority filter over a (2r+1)² box using a summed-area table. */
function majority(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const sat = new Int32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += mask[y * w + x];
      sat[(y + 1) * (w + 1) + x + 1] = sat[y * (w + 1) + x + 1] + row;
    }
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w, x + r + 1);
      const sum = sat[y1 * (w + 1) + x1] - sat[y0 * (w + 1) + x1] - sat[y1 * (w + 1) + x0] + sat[y0 * (w + 1) + x0];
      out[y * w + x] = sum * 2 > (x1 - x0) * (y1 - y0) ? 1 : 0;
    }
  }
  return out;
}

function movingAverage(values: Float64Array, radius: number): Float64Array {
  const out = new Float64Array(values.length);
  for (let i = 0; i < values.length; i++) {
    let s = 0;
    let n = 0;
    for (let k = Math.max(0, i - radius); k <= Math.min(values.length - 1, i + radius); k++) {
      s += values[k];
      n++;
    }
    out[i] = s / n;
  }
  return out;
}

/**
 * Find the head in a photo: top of the hair, hairline, chin and the face's centre line (source px).
 * Input is either an alpha channel (w·h bytes; e.g. removePlainBackground().alpha) or an RGBA buffer
 * (w·h·4; colour enables the face/skin analysis — much more accurate). Pure and deterministic.
 */
export function findHeadLandmarks(alphaOrRgba: ArrayLike<number>, width: number, height: number): HeadLandmarks {
  const w = width;
  const h = height;
  const N = w * h;
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) throw new RangeError('bad image size');
  const hasRgb = alphaOrRgba.length >= N * 4;
  if (!hasRgb && alphaOrRgba.length < N) throw new RangeError('buffer is shorter than width × height');
  const alphaAt = hasRgb ? (i: number) => alphaOrRgba[i * 4 + 3] : (i: number) => alphaOrRgba[i];

  // Silhouette: only meaningful when part of the image is transparent.
  const fg = new Uint8Array(N);
  let fgCount = 0;
  for (let i = 0; i < N; i++) {
    if (alphaAt(i) >= 128) {
      fg[i] = 1;
      fgCount++;
    }
  }
  const fgFrac = fgCount / N;
  const silhouette = fgFrac > 0.02 && fgFrac < 0.92;
  const extentL = new Int32Array(h).fill(-1);
  const extentR = new Int32Array(h).fill(-1);
  let top: number | null = null;
  if (silhouette) {
    const minRow = Math.max(3, Math.round(w * 0.015));
    for (let y = 0; y < h; y++) {
      let c = 0;
      for (let x = 0; x < w; x++) {
        if (!fg[y * w + x]) continue;
        c++;
        if (extentL[y] < 0) extentL[y] = x;
        extentR[y] = x;
      }
      if (top === null && c >= minRow) top = y;
    }
  }
  const extent = (y: number) => (extentL[y] < 0 ? 0 : extentR[y] - extentL[y] + 1);

  // Face: the largest smoothed skin blob in the upper 80 % (colour input only).
  let face: { chin: number; centerX: number; width: number } | null = null;
  if (hasRgb) {
    const skin = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      const o = i * 4;
      if (fg[i] && isSkin(alphaOrRgba[o], alphaOrRgba[o + 1], alphaOrRgba[o + 2])) skin[i] = 1;
    }
    const r = Math.max(1, Math.round(Math.min(w, h) / 200));
    const smoothSkin = majority(skin, w, h, r);
    const { labels, areas } = labelComponents(smoothSkin, w, h);
    // Candidates: big enough, centroid in the upper 80 %, not spanning the frame (a skin-coloured wall
    // or wooden panel touches the borders; a face doesn't). Largest first; first plausible face wins.
    const L = areas.length;
    const sumY = new Float64Array(L);
    const minX = new Int32Array(L).fill(w);
    const maxX = new Int32Array(L).fill(-1);
    const minY = new Int32Array(L).fill(h);
    for (let i = 0; i < N; i++) {
      const l = labels[i];
      if (!l) continue;
      const x = i % w;
      const y = (i - x) / w;
      sumY[l] += y;
      if (x < minX[l]) minX[l] = x;
      if (x > maxX[l]) maxX[l] = x;
      if (y < minY[l]) minY[l] = y;
    }
    const candidates: number[] = [];
    for (let l = 1; l < L; l++) {
      if (areas[l] < N * 0.004 || sumY[l] / areas[l] > h * 0.8) continue;
      const touchesL = minX[l] === 0;
      const touchesR = maxX[l] === w - 1;
      if ((touchesL && touchesR) || (minY[l] === 0 && (touchesL || touchesR))) continue;
      if (maxX[l] - minX[l] + 1 > w * 0.85) continue;
      candidates.push(l);
    }
    candidates.sort((p, q) => areas[q] - areas[p] || p - q);
    for (const l of candidates.slice(0, 3)) {
      const f = analyseFace(labels, l, alphaOrRgba, w, h);
      if (f && f.width <= w * 0.75) {
        face = f;
        break;
      }
    }
  }

  if (face) {
    const { chin, centerX, width: fw } = face;
    let hairline = top !== null && top < chin ? top + HAIR_ABOVE_HAIRLINE * (chin - top) : chin - 1.15 * fw;
    const ratio = (chin - hairline) / fw;
    if (ratio < FACE_RATIO_MIN) hairline = chin - FACE_RATIO_MIN * fw;
    else if (ratio > FACE_RATIO_MAX) hairline = chin - FACE_RATIO_MAX * fw;
    return { top, hairline, chin, centerX, faceWidth: fw, method: 'face' };
  }

  if (top !== null) {
    // Head width: widest silhouette row within the expected skull height (iterate to a fixed point).
    let hw = Math.max(1, extent(Math.min(h - 1, top + Math.round(h * 0.05))));
    for (let iter = 0; iter < 4; iter++) {
      const end = Math.min(h - 1, top + Math.round(0.9 * hw));
      let mx = 0;
      for (let y = top; y <= end; y++) mx = Math.max(mx, extent(y));
      hw = Math.max(1, mx);
    }
    const chin = top + HEAD_HEIGHT_PER_WIDTH * hw;
    const hairline = top + HAIR_ABOVE_HAIRLINE * (chin - top);
    // Centre: mean of the extent midpoints over the head rows.
    let sum = 0;
    let n = 0;
    for (let y = top; y <= Math.min(h - 1, Math.round(chin)); y++) {
      if (extentL[y] < 0) continue;
      sum += (extentL[y] + extentR[y]) / 2;
      n++;
    }
    return { top, hairline, chin, centerX: n ? sum / n : w / 2, faceWidth: hw, method: 'silhouette' };
  }

  // Nothing to go on: assume a centred head-and-shoulders portrait.
  return { top: null, hairline: h * 0.2, chin: h * 0.52, centerX: w / 2, faceWidth: h * 0.3, method: 'default' };
}

/**
 * Chin, centre and width from the face skin blob: the chin is where the jaw's narrowing stops in the
 * blob's width profile, averaged with the under-chin shadow edge when that is clear.
 */
function analyseFace(
  labels: Int32Array,
  label: number,
  rgba: ArrayLike<number>,
  w: number,
  h: number,
): { chin: number; centerX: number; width: number } | null {
  let y0 = h;
  let y1 = -1;
  const left = new Int32Array(h).fill(-1);
  const right = new Int32Array(h).fill(-1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (labels[y * w + x] !== label) continue;
      if (left[y] < 0) left[y] = x;
      right[y] = x;
      if (y < y0) y0 = y;
      y1 = y;
    }
  }
  if (y1 < 0) return null;
  const rows = y1 - y0 + 1;
  // Row extent (not pixel count: eyes, brows and glasses are holes in the skin, not narrowing).
  const widths = new Float64Array(rows);
  for (let k = 0; k < rows; k++) widths[k] = left[y0 + k] < 0 ? 0 : right[y0 + k] - left[y0 + k] + 1;
  const sw = movingAverage(widths, Math.max(2, Math.round(rows / 60)));

  // Walk down: widest row so far, until the profile has narrowed to < 80 % of it (into the jaw).
  let runMax = 0;
  let kWide = 0;
  let kNarrow = -1;
  for (let k = 0; k < rows; k++) {
    if (sw[k] > runMax) {
      runMax = sw[k];
      kWide = k;
    } else if (runMax > 0 && sw[k] < 0.8 * runMax) {
      kNarrow = k;
      break;
    }
  }
  if (kNarrow < 0 || runMax < w * 0.04) return null;
  // Knee: first row after that where the narrowing has (nearly) stopped.
  const step = Math.max(2, Math.round(runMax * 0.02));
  const flat = -0.0015 * runMax;
  let kKnee = rows - 1;
  for (let k = kNarrow; k + step < rows; k++) {
    if ((sw[k + step] - sw[k]) / step >= flat) {
      kKnee = k + (step >> 1);
      break;
    }
  }
  const knee = y0 + kKnee;

  // Face centre line: mean blob midpoint from the widest row to the knee.
  let cs = 0;
  let cn = 0;
  for (let y = y0 + kWide; y <= knee; y++) {
    if (left[y] < 0) continue;
    cs += (left[y] + right[y]) / 2;
    cn++;
  }
  const centerX = cn ? cs / cn : w / 2;

  // Under-chin shadow: steepest luminance drop in a central strip from just above the knee downward
  // (the knee sits at or slightly above the chin; starting higher would catch the lower-lip shadow).
  const half = Math.max(2, Math.round(runMax * 0.13));
  const ya = Math.max(y0, Math.round(knee - 0.04 * runMax));
  const yb = Math.min(h - 1, Math.round(knee + 0.16 * runMax));
  let chin = knee;
  if (yb - ya > 6) {
    const lum = new Float64Array(yb - ya + 1);
    const xa = Math.max(0, Math.round(centerX - half));
    const xb = Math.min(w - 1, Math.round(centerX + half));
    let mean = 0;
    for (let y = ya; y <= yb; y++) {
      let s = 0;
      let n = 0;
      for (let x = xa; x <= xb; x++) {
        const o = (y * w + x) * 4;
        if (rgba[o + 3] < 128) continue;
        s += 0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2];
        n++;
      }
      lum[y - ya] = n ? s / n : 0;
      mean += lum[y - ya];
    }
    mean /= lum.length;
    const sl = movingAverage(lum, Math.max(1, Math.round(runMax * 0.01)));
    const d = Math.max(2, Math.round(runMax * 0.04));
    let bestDrop = 0;
    let bestY = -1;
    for (let k = 0; k + d < sl.length; k++) {
      const drop = sl[k] - sl[k + d];
      if (drop > bestDrop) {
        bestDrop = drop;
        bestY = ya + k + d / 2;
      }
    }
    // A clear shadow edge (≥ 6 % of the skin brightness) sits just below the chin.
    if (bestY >= 0 && bestDrop >= mean * 0.06) chin = (knee + bestY - 0.02 * runMax) / 2;
  }
  return { chin, centerX, width: runMax };
}

/** The crop that puts the landmarks on HEAD_IMAGE's hat line, chin line and centre line. */
export function cropFromLandmarks(lm: Pick<HeadLandmarks, 'hairline' | 'chin' | 'centerX'>, width: number, height: number): CastCrop {
  const S = HEAD_IMAGE.size;
  const span = Math.max(1, lm.chin - lm.hairline);
  const s = ((HEAD_IMAGE.chinLine - HEAD_IMAGE.hatLine) * S) / span; // head px per source px
  const zoom = (s * height) / S;
  const x = HEAD_IMAGE.centerX * S - S / 2 - s * (lm.centerX - width / 2);
  const y = HEAD_IMAGE.hatLine * S - S / 2 - s * (lm.hairline - height / 2);
  const round = (v: number, p: number) => Math.round(v * p) / p;
  return clampCrop({ zoom: round(zoom, 1000), x: round(x, 10), y: round(y, 10), rotation: 0 });
}

/**
 * Auto-fit a photo into the head square: hairline on HEAD_IMAGE.hatLine, chin on chinLine, face centred
 * (long hair doesn't pull it sideways). Pass removePlainBackground().rgba (best) or any RGBA / alpha
 * buffer. Pure and deterministic; the host can fine-tune the result in the editor.
 */
export function suggestCrop(alphaOrRgba: ArrayLike<number>, width: number, height: number): CastCrop {
  return cropFromLandmarks(findHeadLandmarks(alphaOrRgba, width, height), width, height);
}
