/**
 * Santa mode photo store.
 *
 * PRIVACY: the host's photo never leaves this browser. It is shrunk to a small square JPEG on
 * this device and kept in localStorage only (key `rally:santa-photo`), next to a tiny JSON
 * transform (key `rally:santa-photo-adjust`). Nothing here talks to the server or the network:
 * no requests, no sockets. The host page and the /display projector page read it from the same
 * localStorage, so the projector shows it only when opened in the same browser; players' phones
 * never render it (PlayerScreens never asks for it). clearSantaPhoto() deletes both keys.
 *
 *   const photo = useSantaPhoto();        // SantaPhoto | null, live (this tab + other tabs)
 *   await saveSantaPhoto(file);           // throws SantaPhotoError with a friendly message
 *   saveSantaAdjust({ zoom: 1.4 });       // nudge the photo under the beard and hat
 *   clearSantaPhoto();                    // "Remove photo"
 */
import { useSyncExternalStore } from 'react';

export const SANTA_PHOTO_KEY = 'rally:santa-photo';
export const SANTA_ADJUST_KEY = 'rally:santa-photo-adjust';
/** Largest file accepted from the picker (it is shrunk long before it is stored). */
export const SANTA_PHOTO_MAX_BYTES = 10 * 1024 * 1024;
/** Stored photos are square, at most this many px per side. */
export const SANTA_PHOTO_MAX_SIDE = 360;
export const SANTA_PHOTO_QUALITY = 0.85;
export const SANTA_PHOTO_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
export const SANTA_ZOOM_MIN = 1;
export const SANTA_ZOOM_MAX = 2;
export const SANTA_OFFSET_MIN = -30;
export const SANTA_OFFSET_MAX = 30;

/** Only a stored data: image URL is ever rendered (anything else could make the <img> hit the network). */
const DATA_URL_RE = /^data:image\/(?:jpeg|png|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;
/** Sanity cap on what we accept back from storage (a 360px JPEG is ~30–70k characters). */
const MAX_DATA_URL_LENGTH = 1_500_000;

export interface SantaAdjust {
  /** Photo zoom inside the circle, 1 (fit) … 2. */
  zoom: number;
  /** Vertical photo shift in % of the circle size: negative moves the face up, positive down (-30 … 30). */
  offsetY: number;
  /** Tiny round spectacles on the nose. */
  glasses: boolean;
}

export interface SantaPhoto {
  /** `data:image/jpeg;base64,…` (square, <= 360px). */
  dataUrl: string;
  adjust: SantaAdjust;
}

export const DEFAULT_SANTA_ADJUST: SantaAdjust = Object.freeze({ zoom: 1, offsetY: 0, glasses: false });

export type SantaPhotoErrorCode = 'type' | 'size' | 'empty' | 'decode' | 'quota' | 'storage' | 'unsupported';

/** Every failure carries a message that can be shown to the host as-is. */
export class SantaPhotoError extends Error {
  readonly code: SantaPhotoErrorCode;
  constructor(code: SantaPhotoErrorCode, message: string) {
    super(message);
    this.name = 'SantaPhotoError';
    this.code = code;
  }
}

const MESSAGES: Record<SantaPhotoErrorCode, string> = {
  type: "That file type isn't supported. Pick a PNG, JPEG, WebP or GIF photo.",
  size: 'That photo is over 10 MB. Pick a smaller one (a screenshot of it works great).',
  empty: 'That file is empty. Pick another photo.',
  decode: "We couldn't open that image. It may be damaged or in a format this browser can't read. Try a JPEG or PNG.",
  quota: "This browser's storage for Rally is full, so the photo couldn't be saved. Try a smaller photo, or clear this site's data.",
  storage: "This browser won't let Rally save the photo (site storage is turned off or private browsing is blocking it).",
  unsupported: "This browser can't prepare the photo. Try an up-to-date Chrome, Edge, Firefox or Safari.",
};

const fail = (code: SantaPhotoErrorCode, message = MESSAGES[code]) => new SantaPhotoError(code, message);

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

function toNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}

/** Coerce anything (stored JSON, slider values) into a valid transform: zoom 1–2, offsetY -30…30. */
export function normalizeSantaAdjust(value: unknown): SantaAdjust {
  const v = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  return {
    zoom: Math.round(clamp(toNumber(v.zoom, DEFAULT_SANTA_ADJUST.zoom), SANTA_ZOOM_MIN, SANTA_ZOOM_MAX) * 100) / 100,
    offsetY: Math.round(clamp(toNumber(v.offsetY, DEFAULT_SANTA_ADJUST.offsetY), SANTA_OFFSET_MIN, SANTA_OFFSET_MAX) * 10) / 10,
    glasses: v.glasses === true,
  };
}

/** True for the only kind of value we render: a base64 data: URL of a PNG/JPEG/WebP/GIF. */
export function isSantaDataUrl(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_DATA_URL_LENGTH && DATA_URL_RE.test(value);
}

/** Throws a SantaPhotoError if the picked file can't be used (checked before decoding). */
export function validateSantaFile(file: { type?: string; size?: number } | null | undefined): void {
  if (!file || typeof file.size !== 'number' || file.size <= 0) throw fail('empty');
  const type = (file.type ?? '').toLowerCase();
  if (type === 'image/heic' || type === 'image/heif') {
    throw fail('type', "iPhone HEIC photos can't be read here. Pick a JPEG or PNG instead (a screenshot of the photo works too).");
  }
  if (!SANTA_PHOTO_TYPES.includes(type)) throw fail('type');
  if (file.size > SANTA_PHOTO_MAX_BYTES) throw fail('size');
}

export interface SquareCrop {
  /** Source rectangle (centred square). */
  sx: number;
  sy: number;
  side: number;
  /** Output canvas side in px (never upscaled, at most `maxSide`). */
  out: number;
}

/** Centre-crop a width×height image to a square, downscaled to at most `maxSide` px. */
export function squareCrop(width: number, height: number, maxSide = SANTA_PHOTO_MAX_SIDE): SquareCrop {
  const side = Math.min(width, height);
  return {
    sx: (width - side) / 2,
    sy: (height - side) / 2,
    side,
    out: Math.max(1, Math.min(maxSide, Math.round(side))),
  };
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

function getStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null; // e.g. SecurityError when site data is blocked
  }
}

function readRaw(key: string): string | null {
  try {
    return getStorage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const { name, code } = err as { name?: unknown; code?: unknown };
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED' || code === 22 || code === 1014;
}

function parseAdjust(raw: string | null): SantaAdjust {
  if (!raw) return { ...DEFAULT_SANTA_ADJUST };
  try {
    return normalizeSantaAdjust(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_SANTA_ADJUST };
  }
}

function buildPhoto(photoRaw: string | null, adjustRaw: string | null): SantaPhoto | null {
  return isSantaDataUrl(photoRaw) ? { dataUrl: photoRaw, adjust: parseAdjust(adjustRaw) } : null;
}

/** The stored photo + transform, or null (nothing stored, storage blocked, or an invalid value). */
export function loadSantaPhoto(): SantaPhoto | null {
  return buildPhoto(readRaw(SANTA_PHOTO_KEY), readRaw(SANTA_ADJUST_KEY));
}

/** The stored transform (defaults when missing or invalid). */
export function loadSantaAdjust(): SantaAdjust {
  return parseAdjust(readRaw(SANTA_ADJUST_KEY));
}

/** Merge `next` into the stored transform, validate it, save it and notify listeners. */
export function saveSantaAdjust(next: Partial<SantaAdjust>): SantaAdjust {
  const adjust = normalizeSantaAdjust({ ...loadSantaAdjust(), ...next });
  const storage = getStorage();
  if (!storage) throw fail('storage');
  try {
    storage.setItem(SANTA_ADJUST_KEY, JSON.stringify(adjust));
  } catch (err) {
    throw fail(isQuotaError(err) ? 'quota' : 'storage');
  }
  notify();
  return adjust;
}

/**
 * Store an already-prepared data: URL (what saveSantaPhoto does after shrinking the file).
 * If storage is full, the old photo is dropped to make room; if it still doesn't fit, the old
 * photo is put back and a 'quota' error is thrown.
 */
export function storeSantaPhoto(dataUrl: string, adjust: Partial<SantaAdjust> = {}): SantaPhoto {
  if (!isSantaDataUrl(dataUrl)) throw fail('decode');
  const storage = getStorage();
  if (!storage) throw fail('storage');
  const normalized = normalizeSantaAdjust({ ...DEFAULT_SANTA_ADJUST, ...adjust });
  try {
    storage.setItem(SANTA_PHOTO_KEY, dataUrl);
  } catch (err) {
    if (!isQuotaError(err)) throw fail('storage');
    const previous = readRaw(SANTA_PHOTO_KEY);
    try {
      storage.removeItem(SANTA_PHOTO_KEY);
      storage.setItem(SANTA_PHOTO_KEY, dataUrl);
    } catch {
      try {
        if (previous !== null) storage.setItem(SANTA_PHOTO_KEY, previous);
      } catch {
        // Nothing more we can do; the old photo is gone either way.
      }
      notify();
      throw fail('quota');
    }
  }
  try {
    storage.setItem(SANTA_ADJUST_KEY, JSON.stringify(normalized));
  } catch {
    // The transform is optional (defaults apply); the photo itself was saved.
  }
  notify();
  return { dataUrl, adjust: normalized };
}

/** "Remove photo": delete the photo and its transform from this browser. */
export function clearSantaPhoto(): void {
  const storage = getStorage();
  try {
    storage?.removeItem(SANTA_PHOTO_KEY);
    storage?.removeItem(SANTA_ADJUST_KEY);
  } catch {
    // Storage blocked: there is nothing stored to remove.
  }
  notify();
}

// ---------------------------------------------------------------------------
// Image processing (browser only; local decode + canvas, no network)
// ---------------------------------------------------------------------------

interface Decoded {
  source: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
}

async function decodeImage(file: Blob): Promise<Decoded> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close?.() };
    } catch {
      // Fall back to <img> below (some browsers decode more types that way).
    }
  }
  if (typeof Image === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') throw fail('decode');
  const url = URL.createObjectURL(file); // a local blob: URL, never sent anywhere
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
    throw fail('decode');
  }
}

/** Decode `file`, centre-crop it to a square, shrink to <= 360px and export a JPEG data: URL. */
export async function santaPhotoToDataUrl(file: Blob): Promise<string> {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') throw fail('unsupported');
  const decoded = await decodeImage(file);
  try {
    if (!(decoded.width > 0 && decoded.height > 0)) throw fail('decode');
    const crop = squareCrop(decoded.width, decoded.height);
    const canvas = document.createElement('canvas');
    canvas.width = crop.out;
    canvas.height = crop.out;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw fail('unsupported');
    ctx.fillStyle = '#ffffff'; // transparent PNG/GIF areas become white, not black, in the JPEG
    ctx.fillRect(0, 0, crop.out, crop.out);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    try {
      ctx.drawImage(decoded.source, crop.sx, crop.sy, crop.side, crop.side, 0, 0, crop.out, crop.out);
    } catch {
      throw fail('decode');
    }
    const dataUrl = canvas.toDataURL('image/jpeg', SANTA_PHOTO_QUALITY);
    if (!isSantaDataUrl(dataUrl)) throw fail('unsupported');
    return dataUrl;
  } finally {
    decoded.release();
  }
}

/**
 * Validate, shrink and store a picked photo (PNG/JPEG/WebP/GIF, <= 10 MB). A new photo resets
 * zoom and offset (the glasses choice is kept) unless `options.adjust` says otherwise.
 * Rejects with a SantaPhotoError whose message is safe to show.
 */
export async function saveSantaPhoto(file: Blob, options: { adjust?: Partial<SantaAdjust> } = {}): Promise<SantaPhoto> {
  validateSantaFile(file);
  let dataUrl: string;
  try {
    dataUrl = await santaPhotoToDataUrl(file);
  } catch (err) {
    throw err instanceof SantaPhotoError ? err : fail('decode');
  }
  return storeSantaPhoto(dataUrl, { glasses: loadSantaAdjust().glasses, ...options.adjust });
}

// ---------------------------------------------------------------------------
// Live subscription (same tab via notify(), other tabs via the 'storage' event)
// ---------------------------------------------------------------------------

const listeners = new Set<() => void>();
let storageTarget: EventTarget | null = null;
let cache: { photoRaw: string | null; adjustRaw: string | null; value: SantaPhoto | null } = { photoRaw: null, adjustRaw: null, value: null };

function notify(): void {
  for (const listener of [...listeners]) listener();
}

function onStorage(event: Event): void {
  const key = (event as StorageEvent).key;
  // key === null: another tab called localStorage.clear().
  if (key === null || key === undefined || key === SANTA_PHOTO_KEY || key === SANTA_ADJUST_KEY) notify();
}

/** Subscribe to photo/transform changes. Returns an unsubscribe function. */
export function subscribeSantaPhoto(listener: () => void): () => void {
  listeners.add(listener);
  if (!storageTarget && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    storageTarget = window;
    storageTarget.addEventListener('storage', onStorage);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && storageTarget) {
      storageTarget.removeEventListener('storage', onStorage);
      storageTarget = null;
    }
  };
}

/** Current value; returns the same object until the stored strings change (useSyncExternalStore-safe). */
export function getSantaPhotoSnapshot(): SantaPhoto | null {
  const photoRaw = readRaw(SANTA_PHOTO_KEY);
  const adjustRaw = readRaw(SANTA_ADJUST_KEY);
  if (photoRaw !== cache.photoRaw || adjustRaw !== cache.adjustRaw) {
    cache = { photoRaw, adjustRaw, value: buildPhoto(photoRaw, adjustRaw) };
  }
  return cache.value;
}

const serverSnapshot = (): SantaPhoto | null => null;

/** The Santa photo stored in this browser (null if none). Re-renders on save/adjust/clear, in any tab. */
export function useSantaPhoto(): SantaPhoto | null {
  return useSyncExternalStore(subscribeSantaPhoto, getSantaPhotoSnapshot, serverSnapshot);
}
