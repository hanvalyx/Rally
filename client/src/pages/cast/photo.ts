/**
 * Christmas cast editor: photo plumbing. Pure image maths lives in client/src/cast/process.ts; this
 * file adds the browser parts (decode, canvas, PNG/JPEG encoding) around it.
 *
 *   Upload:  File → decode (createImageBitmap, else <img>) → canvas (≤ 2048 px, cheap) → downscaleRGBA
 *            (≤ SOURCE_MAX_SIDE, box filter) → processPhoto(): removePlainBackground + suggestCrop for
 *            both the original and the cut-out (the host toggles "Remove plain background").
 *   Re-edit: the saved source (/media/<key>, same origin, already processed) → decode → savedPhoto().
 *   Draw:    paintHead() = the canvas equivalent of renderHeadRGBA (cropToMatrix transform, then the
 *            head mask with 'destination-in'); paintStage() = the same photo transform scaled into the
 *            crop stage (stageMatrix). Both take any 2D-context-like target, so tests can check them
 *            against renderHeadRGBA with a software canvas.
 *   Save:    encodeHeadPng() renders the final 512 px head with renderHeadRGBA itself (exact, the same
 *            path the starter heads were made with) → PNG; encodeSource() → PNG when it has transparency,
 *            JPEG otherwise, shrunk until it fits the server's upload limit (crops don't depend on pixel
 *            size, so shrinking never moves the face).
 *
 * Everything stays in this browser until the host presses Save.
 */
import { HEAD_IMAGE, type CastCrop } from '../../../../shared/cast.ts';
import { headMaskAlphaMap, headMaskImage, type HeadMaskShape } from '../../cast/headMask.ts';
import {
  applyMatrix,
  cropFromLandmarks,
  cropToMatrix,
  downscaleRGBA,
  findHeadLandmarks,
  invertMatrix,
  removePlainBackground,
  renderHeadRGBA,
  SOURCE_MAX_SIDE,
  type HeadLandmarks,
  type RgbaImage,
  type RgbaImageLike,
} from '../../cast/process.ts';
import { stageMatrix } from './cropModel.ts';

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type CastPhotoErrorCode = 'type' | 'size' | 'empty' | 'decode' | 'load' | 'too_big' | 'unsupported';

export const CAST_PHOTO_ERRORS: Record<CastPhotoErrorCode, string> = {
  type: 'That file isn’t a photo. Pick a JPEG, PNG or WebP image.',
  size: 'That photo is over 40 MB. Pick a smaller one.',
  empty: 'That file is empty. Pick another photo.',
  decode: 'We couldn’t open that photo. It may be damaged or in a format this browser can’t read. Try a JPEG or PNG.',
  load: 'Couldn’t load the saved photo. Check your connection and try again.',
  too_big: 'This photo is too large to upload, even after shrinking it. Try a smaller one.',
  unsupported: 'This browser can’t edit photos. Try an up-to-date Chrome, Edge, Firefox or Safari.',
};

export class CastPhotoError extends Error {
  code: CastPhotoErrorCode;
  constructor(code: CastPhotoErrorCode) {
    super(CAST_PHOTO_ERRORS[code]);
    this.code = code;
  }
}

/** Largest file the editor will try to open (it is shrunk long before upload). */
export const PICK_MAX_BYTES = 40 * 1024 * 1024;
/** First, cheap browser downscale before the box filter (keeps memory sane for 48 MP photos). */
const DECODE_MAX_SIDE = 2048;

/** Throws CastPhotoError for files the editor shouldn't try to open. Files without a type are tried. */
export function validateCastFile(file: { type?: string; size?: number } | null | undefined): void {
  if (!file) throw new CastPhotoError('empty');
  const type = file.type ?? '';
  if (type && !type.startsWith('image/')) throw new CastPhotoError('type');
  if (type === 'image/svg+xml') throw new CastPhotoError('type');
  const size = file.size ?? 0;
  if (size <= 0) throw new CastPhotoError('empty');
  if (size > PICK_MAX_BYTES) throw new CastPhotoError('size');
}

// ---------------------------------------------------------------------------
// The photo being edited
// ---------------------------------------------------------------------------

export interface EditorPhoto {
  /** 'upload' = picked just now (not saved yet); 'saved' = the stored source, re-edited. */
  origin: 'upload' | 'saved';
  /** Upload: the downscaled photo as picked. Saved: the stored (already processed) source. */
  original: RgbaImage;
  /** Upload only: `original` with its plain background removed (null when re-editing). */
  cutout: RgbaImage | null;
  /** Upload: whether background removal trusted the result (the toggle's default). Saved: the stored setting. */
  confident: boolean;
  /** Auto-fit crops (suggestCrop) for the original and the cut-out. */
  fit: { original: CastCrop; cutout: CastCrop | null };
  /** Where the head is in each version (source px), for the placement hints. */
  landmarks: { original: HeadLandmarks; cutout: HeadLandmarks | null };
}

/** The image the head is cut from, given the "Remove plain background" toggle. */
export function sourceOf(photo: EditorPhoto, removeBackground: boolean): RgbaImage {
  return removeBackground && photo.cutout ? photo.cutout : photo.original;
}

/** Auto-fit crop for the current source. */
export function fitOf(photo: EditorPhoto, removeBackground: boolean): CastCrop {
  return removeBackground && photo.fit.cutout ? photo.fit.cutout : photo.fit.original;
}

/** Head landmarks of the current source. */
export function landmarksOf(photo: EditorPhoto, removeBackground: boolean): HeadLandmarks {
  return removeBackground && photo.landmarks.cutout ? photo.landmarks.cutout : photo.landmarks.original;
}

/** findHeadLandmarks + cropFromLandmarks (= suggestCrop) without finding the landmarks twice. */
function analyse(img: RgbaImage): { landmarks: HeadLandmarks; fit: CastCrop } {
  const landmarks = findHeadLandmarks(img.data, img.width, img.height);
  return { landmarks, fit: cropFromLandmarks(landmarks, img.width, img.height) };
}

/**
 * A freshly picked photo (any size, RGBA): downscale to ≤ SOURCE_MAX_SIDE, remove a plain background
 * and auto-fit both versions. Pure (node-testable); ~0.2–0.5 s for a phone photo.
 */
export function processPhoto(img: RgbaImageLike): EditorPhoto {
  const original = downscaleRGBA(img, SOURCE_MAX_SIDE);
  const removal = removePlainBackground(original);
  const cutout = removal.rgba;
  const a = analyse(original);
  const b = analyse(cutout);
  return {
    origin: 'upload',
    original,
    cutout,
    confident: removal.confident,
    fit: { original: a.fit, cutout: b.fit },
    landmarks: { original: a.landmarks, cutout: b.landmarks },
  };
}

/** The stored source, re-opened for adjusting (already processed; no second background pass). */
export function savedPhoto(img: RgbaImageLike, removeBackground: boolean): EditorPhoto {
  const original = downscaleRGBA(img, SOURCE_MAX_SIDE);
  const a = analyse(original);
  return {
    origin: 'saved',
    original,
    cutout: null,
    confident: removeBackground,
    fit: { original: a.fit, cutout: null },
    landmarks: { original: a.landmarks, cutout: null },
  };
}

/**
 * How much of a cut-out person falls outside the head shape above the chin line (hair or ears the saved
 * head would lose), as a fraction of what is inside it. Sampled on a coarse grid (cheap enough to run on
 * every crop change). Only meaningful for sources with transparency (background removed); returns 0
 * for opaque photos, where there is no silhouette to judge.
 */
export function hairOutsideFraction(source: RgbaImageLike, crop: CastCrop, shape: HeadMaskShape, grid = 72): number {
  if (!hasTransparency(source)) return 0;
  const { width: w, height: h, data } = source;
  const inv = invertMatrix(cropToMatrix(crop, w, h, grid));
  const mask = headMaskAlphaMap(grid, shape);
  const chinRow = Math.floor(HEAD_IMAGE.chinLine * grid);
  const pad = Math.round(grid / 4); // also look past the square's top and sides (hair pushed out of it)
  let inside = 0;
  let outside = 0;
  for (let y = -pad; y < chinRow; y++) {
    for (let x = -pad; x < grid + pad; x++) {
      const m = x >= 0 && y >= 0 && x < grid ? mask[y * grid + x] : 0;
      if (m > 0.2 && m < 0.8) continue; // the soft edge itself
      const [sx, sy] = applyMatrix(inv, x + 0.5, y + 0.5);
      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      if (ix < 0 || iy < 0 || ix >= w || iy >= h || data[(iy * w + ix) * 4 + 3] < 128) continue;
      if (m >= 0.8) inside++;
      else outside++;
    }
  }
  return inside === 0 ? 0 : outside / inside;
}

/** Above this hairOutsideFraction the editor suggests zooming out / moving the photo. */
export const HAIR_OUTSIDE_WARN = 0.04;

/**
 * How much of the head shape the photo actually fills (above the chin line): the share of the mask's
 * solid inside covered by opaque photo pixels. About 0.4–0.7 for a well-placed cut-out head, 1 for an
 * opaque photo covering the square, and 0 when background removal took the whole person away (a busy
 * photo) or the photo was moved out of the square. Coarse grid; cheap enough for every crop change.
 */
export function headFill(source: RgbaImageLike, crop: CastCrop, shape: HeadMaskShape, grid = 72): number {
  const { width: w, height: h, data } = source;
  const inv = invertMatrix(cropToMatrix(crop, w, h, grid));
  const mask = headMaskAlphaMap(grid, shape);
  const chinRow = Math.floor(HEAD_IMAGE.chinLine * grid);
  let solid = 0;
  let filled = 0;
  for (let y = 0; y < chinRow; y++) {
    for (let x = 0; x < grid; x++) {
      if (mask[y * grid + x] < 0.8) continue;
      solid++;
      const [sx, sy] = applyMatrix(inv, x + 0.5, y + 0.5);
      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      if (ix >= 0 && iy >= 0 && ix < w && iy < h && data[(iy * w + ix) * 4 + 3] >= 128) filled++;
    }
  }
  return solid === 0 ? 0 : filled / solid;
}

/** Below this headFill the saved head would be (nearly) empty — a hat and collar over nothing — so Save is held back. */
export const HEAD_FILL_MIN = 0.08;

/** Placement hint thresholds (HEAD_IMAGE fractions): chin this far below the chin line, hairline this far above the brim. */
export const FIT_TOLERANCE = { chinBelow: 0.04, hairlineAbove: 0.06 } as const;

export type FitHint = 'chin' | 'forehead' | 'hair' | 'empty';

export const FIT_HINT_TEXT: Record<FitHint, string> = {
  chin: 'The chin is below the chin line, so the fur collar would hide it. Zoom out a little or move the photo up.',
  forehead: 'The hairline is well above the hat brim, so the hat would cover the forehead. Move the photo down or zoom out.',
  hair: 'Some hair is outside the bright area and would be cut off. Zoom out a little or move the photo.',
  empty: 'No face in the head area, so the character would be an empty hat. Switch off “Remove plain background” (this photo’s background may not be plain), move or zoom the photo so the face fills the bright area, or choose another photo.',
};

/**
 * Placement checks for the current crop. 'empty' (the head shape is all but empty: headFill below
 * HEAD_FILL_MIN) comes alone and blocks saving; the others are gentle hints: the chin under the collar,
 * the forehead under the hat (both from the photo's head landmarks; skipped when none were found) and
 * hair outside the head shape (cut-out photos only). Cheap; run on every crop change.
 */
export function fitHints(source: RgbaImageLike, landmarks: Pick<HeadLandmarks, 'hairline' | 'chin' | 'centerX' | 'method'> | null, crop: CastCrop, shape: HeadMaskShape): FitHint[] {
  if (headFill(source, crop, shape) < HEAD_FILL_MIN) return ['empty'];
  const hints: FitHint[] = [];
  if (landmarks && landmarks.method !== 'default') {
    const m = cropToMatrix(crop, source.width, source.height, 1);
    const [, chinV] = applyMatrix(m, landmarks.centerX, landmarks.chin);
    const [, hairV] = applyMatrix(m, landmarks.centerX, landmarks.hairline);
    if (chinV > HEAD_IMAGE.chinLine + FIT_TOLERANCE.chinBelow) hints.push('chin');
    if (hairV < HEAD_IMAGE.hatLine - FIT_TOLERANCE.hairlineAbove) hints.push('forehead');
  }
  if (hairOutsideFraction(source, crop, shape) > HAIR_OUTSIDE_WARN) hints.push('hair');
  return hints;
}

const transparencyCache = new WeakMap<object, boolean>();

/** True when any pixel is not fully opaque (cached per image object). */
export function hasTransparency(img: RgbaImageLike): boolean {
  const hit = transparencyCache.get(img);
  if (hit !== undefined) return hit;
  const { data } = img;
  let found = false;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 255) {
      found = true;
      break;
    }
  }
  transparencyCache.set(img, found);
  return found;
}

// ---------------------------------------------------------------------------
// Painting (canvas-like targets)
// ---------------------------------------------------------------------------

/** The bits of CanvasRenderingContext2D the painters use (a software canvas in tests). */
export interface PaintTarget<I> {
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  drawImage(image: I, dx: number, dy: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  globalCompositeOperation: string;
  imageSmoothingEnabled: boolean;
  imageSmoothingQuality?: string;
}

function reset<I>(ctx: PaintTarget<I>, size: number): void {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  ctx.clearRect(0, 0, size, size);
  ctx.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
}

/**
 * The head at `size` px — the canvas equivalent of renderHeadRGBA(source, crop, size): the photo through
 * cropToMatrix, then multiplied by the head mask (`mask` = a canvas holding headMaskImage(size, shape);
 * null = unmasked). The photo's own alpha (background removal) comes along with it.
 */
export function paintHead<I>(ctx: PaintTarget<I>, source: I, srcWidth: number, srcHeight: number, crop: CastCrop, size: number, mask: I | null): void {
  reset(ctx, size);
  const m = cropToMatrix(crop, srcWidth, srcHeight, size);
  ctx.setTransform(m.a, m.b, m.c, m.d, m.e, m.f);
  ctx.drawImage(source, 0, 0);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (mask) {
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(mask, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
  }
}

/** The whole photo on the crop stage canvas (`canvasPx` square): same transform, scaled into the stage. */
export function paintStage<I>(ctx: PaintTarget<I>, source: I, srcWidth: number, srcHeight: number, crop: CastCrop, canvasPx: number): void {
  reset(ctx, canvasPx);
  const m = stageMatrix(crop, srcWidth, srcHeight, canvasPx);
  ctx.setTransform(m.a, m.b, m.c, m.d, m.e, m.f);
  ctx.drawImage(source, 0, 0);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

// ---------------------------------------------------------------------------
// Browser canvas helpers
// ---------------------------------------------------------------------------

function canUseCanvas(): boolean {
  return typeof document !== 'undefined' && typeof document.createElement === 'function' && typeof ImageData !== 'undefined';
}

export function createCanvas(width: number, height: number): HTMLCanvasElement {
  if (!canUseCanvas()) throw new CastPhotoError('unsupported');
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function context2d(canvas: HTMLCanvasElement, readBack = false): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d', readBack ? { willReadFrequently: true } : undefined);
  if (!ctx) throw new CastPhotoError('unsupported');
  return ctx;
}

const canvasCache = new WeakMap<RgbaImage, HTMLCanvasElement>();

/** An RGBA image on a canvas (cached per image object; treat the canvas as read-only). */
export function imageCanvas(img: RgbaImage): HTMLCanvasElement {
  const hit = canvasCache.get(img);
  if (hit) return hit;
  const canvas = createCanvas(img.width, img.height);
  context2d(canvas).putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
  canvasCache.set(img, canvas);
  return canvas;
}

const maskCache = new Map<string, HTMLCanvasElement>();

/** headMaskImage(size, shape) on a canvas, for paintHead's 'destination-in' step (cached). */
export function maskCanvas(size: number, shape: HeadMaskShape): HTMLCanvasElement {
  const key = `${shape}:${size}`;
  const hit = maskCache.get(key);
  if (hit) return hit;
  const mask = headMaskImage(size, shape);
  const canvas = createCanvas(mask.width, mask.height);
  context2d(canvas).putImageData(new ImageData(mask.data, mask.width, mask.height), 0, 0);
  maskCache.set(key, canvas);
  return canvas;
}

export function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new CastPhotoError('unsupported'))), type, quality);
    } catch {
      reject(new CastPhotoError('unsupported'));
    }
  });
}

/** A small PNG data: URL of an image (the before / after thumbnails). */
export function thumbnailUrl(img: RgbaImage, maxSide = 220): string {
  const small = downscaleRGBA(img, maxSide);
  return imageCanvas(small).toDataURL('image/png');
}

// ---------------------------------------------------------------------------
// Decode
// ---------------------------------------------------------------------------

interface Decoded {
  source: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
}

async function decodeBlob(blob: Blob): Promise<Decoded> {
  if (typeof createImageBitmap === 'function') {
    try {
      // 'from-image' = respect the EXIF orientation of phone photos.
      const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close?.() };
    } catch {
      // Fall back to <img> (some browsers decode more formats that way, e.g. HEIC in Safari).
    }
  }
  if (typeof Image === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new CastPhotoError('unsupported');
  }
  const url = URL.createObjectURL(blob); // a local blob: URL, never sent anywhere
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('decode'));
      img.src = url;
    });
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, release: () => URL.revokeObjectURL(url) };
  } catch {
    URL.revokeObjectURL(url);
    throw new CastPhotoError('decode');
  }
}

/** Decode any browser-readable image into RGBA, at most `maxSide` px on its longest side. */
export async function blobToRgba(blob: Blob, maxSide: number = SOURCE_MAX_SIDE): Promise<RgbaImage> {
  const decoded = await decodeBlob(blob);
  try {
    const { width: w, height: h } = decoded;
    if (!(w > 0 && h > 0)) throw new CastPhotoError('decode');
    const scale = Math.min(1, DECODE_MAX_SIDE / Math.max(w, h));
    const cw = Math.max(1, Math.round(w * scale));
    const ch = Math.max(1, Math.round(h * scale));
    const canvas = createCanvas(cw, ch);
    const ctx = context2d(canvas, true);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    let data: ImageData;
    try {
      ctx.drawImage(decoded.source, 0, 0, cw, ch);
      data = ctx.getImageData(0, 0, cw, ch);
    } catch {
      throw new CastPhotoError('decode');
    }
    return downscaleRGBA(data, maxSide);
  } finally {
    decoded.release();
  }
}

/** Let the browser paint (the "Cutting out the background…" status) before a heavy step. */
const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 16));

export type PhotoStep = 'decode' | 'background';

/** A picked file → an EditorPhoto (decode, downscale, background removal, auto-fit). */
export async function preparePhotoFile(file: File, onStep?: (step: PhotoStep) => void): Promise<EditorPhoto> {
  validateCastFile(file);
  onStep?.('decode');
  await breathe();
  const rgba = await blobToRgba(file);
  onStep?.('background');
  await breathe();
  return processPhoto(rgba);
}

/** The saved source (same-origin /media URL) → an EditorPhoto for re-adjusting. */
export async function loadSavedPhoto(url: string, removeBackground: boolean, signal?: AbortSignal): Promise<EditorPhoto> {
  let blob: Blob;
  try {
    const res = await fetch(url, { credentials: 'same-origin', signal });
    if (!res.ok) throw new Error(String(res.status));
    blob = await res.blob();
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new CastPhotoError('load');
  }
  return savedPhoto(await blobToRgba(blob), removeBackground);
}

// ---------------------------------------------------------------------------
// Encode (Save)
// ---------------------------------------------------------------------------

/** The final head PNG (HEAD_IMAGE.size square): renderHeadRGBA × mask × background alpha. */
export async function encodeHeadPng(source: RgbaImage, crop: CastCrop, shape: HeadMaskShape): Promise<Blob> {
  const head = renderHeadRGBA(source, crop, HEAD_IMAGE.size, { maskShape: shape });
  const canvas = createCanvas(head.width, head.height);
  context2d(canvas).putImageData(new ImageData(head.data, head.width, head.height), 0, 0);
  return canvasToBlob(canvas, 'image/png');
}

/**
 * The source photo for re-editing later: PNG when it has transparency (background removed), JPEG
 * otherwise; shrunk (×0.75 per try) until it fits under `maxBytes`.
 */
export async function encodeSource(img: RgbaImage, maxBytes: number): Promise<Blob> {
  const alpha = hasTransparency(img);
  let current = img;
  for (let attempt = 0; attempt < 5; attempt++) {
    const blob = await canvasToBlob(imageCanvas(current), alpha ? 'image/png' : 'image/jpeg', alpha ? undefined : 0.92);
    if (blob.size <= maxBytes * 0.97) return blob;
    const side = Math.max(current.width, current.height);
    if (side <= 256) break;
    current = downscaleRGBA(current, Math.round(side * 0.75));
  }
  throw new CastPhotoError('too_big');
}
