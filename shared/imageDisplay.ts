/**
 * Per-question image display settings (enhancement 3), saved with each question and copied into
 * published snapshots. Configured separately for the big screen ("stage": host + projector) and
 * for players' phones.
 *
 * Backward compatibility: a question with NO settings (null) renders exactly as before —
 * DEFAULT_IMAGE_DISPLAY reproduces the original look (contain, no zoom, centred; stage "medium" =
 * the original height rules, phone "small" = the original 7rem max height, shown on phones).
 *
 * Frame semantics (both views):
 *  - fit 'contain' shows the whole picture inside its box; 'cover' fills the box and crops.
 *  - zoom 1–3 scales the picture inside its box (cropping at the box edges).
 *  - x / y (0–100, %) are the focal point: CSS object-position, and the transform-origin for zoom.
 *    With fit 'contain' and zoom 1 the whole image is visible, so x / y have no visible effect.
 *  - size picks the box height preset for that view.
 */
export type ImageFit = 'contain' | 'cover';
export type StageImageSize = 'small' | 'medium' | 'large' | 'xlarge';
export type PhoneImageSize = 'small' | 'medium' | 'large';

export interface ImageFrame {
  fit: ImageFit;
  /** 1 (no zoom) to 3. */
  zoom: number;
  /** Focal point, 0–100 (% from the left). */
  x: number;
  /** Focal point, 0–100 (% from the top). */
  y: number;
}

export interface StageImageFrame extends ImageFrame {
  size: StageImageSize;
}

export interface PhoneImageFrame extends ImageFrame {
  size: PhoneImageSize;
  /** Show the question image on players' phones at all. */
  show: boolean;
}

export interface ImageDisplay {
  stage: StageImageFrame;
  phone: PhoneImageFrame;
}

export const IMAGE_ZOOM = { min: 1, max: 3, step: 0.05 } as const;
export const STAGE_IMAGE_SIZES: readonly StageImageSize[] = ['small', 'medium', 'large', 'xlarge'];
export const PHONE_IMAGE_SIZES: readonly PhoneImageSize[] = ['small', 'medium', 'large'];

export const DEFAULT_IMAGE_DISPLAY: ImageDisplay = {
  stage: { fit: 'contain', zoom: 1, x: 50, y: 50, size: 'medium' },
  phone: { fit: 'contain', zoom: 1, x: 50, y: 50, size: 'small', show: true },
};

const clamp = (n: unknown, min: number, max: number, fallback: number): number =>
  typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;

function frame<T extends ImageFrame>(raw: Partial<T> | undefined, def: T): ImageFrame {
  return {
    fit: raw?.fit === 'cover' || raw?.fit === 'contain' ? raw.fit : def.fit,
    zoom: Math.round(clamp(raw?.zoom, IMAGE_ZOOM.min, IMAGE_ZOOM.max, def.zoom) * 100) / 100,
    x: Math.round(clamp(raw?.x, 0, 100, def.x) * 10) / 10,
    y: Math.round(clamp(raw?.y, 0, 100, def.y) * 10) / 10,
  };
}

/** Fill in defaults and clamp every value. null / undefined → the original look. */
export function resolveImageDisplay(d: Partial<{ stage: Partial<StageImageFrame>; phone: Partial<PhoneImageFrame> }> | null | undefined): ImageDisplay {
  const s = d?.stage;
  const p = d?.phone;
  return {
    stage: {
      ...frame(s, DEFAULT_IMAGE_DISPLAY.stage),
      size: s?.size && STAGE_IMAGE_SIZES.includes(s.size) ? s.size : DEFAULT_IMAGE_DISPLAY.stage.size,
    },
    phone: {
      ...frame(p, DEFAULT_IMAGE_DISPLAY.phone),
      size: p?.size && PHONE_IMAGE_SIZES.includes(p.size) ? p.size : DEFAULT_IMAGE_DISPLAY.phone.size,
      show: typeof p?.show === 'boolean' ? p.show : DEFAULT_IMAGE_DISPLAY.phone.show,
    },
  };
}

/** True when the settings would render exactly like the original (so they can be stored as null). */
export function isDefaultImageDisplay(d: ImageDisplay | null | undefined): boolean {
  if (!d) return true;
  const r = resolveImageDisplay(d);
  return JSON.stringify(r) === JSON.stringify(DEFAULT_IMAGE_DISPLAY);
}
