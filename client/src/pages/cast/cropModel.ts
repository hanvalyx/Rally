/**
 * Christmas cast editor: the pure parts (no DOM, no React), so they are unit-tested in node.
 *
 *  - Crop stage geometry: the stage shows the head square (HEAD_IMAGE space, 512 head px) plus a margin
 *    on every side, so the photo around the head stays visible (dimmed). stageMatrix() is the canvas
 *    transform for it; it is cropToMatrix() (the exact transform renderHeadRGBA uses) followed by a
 *    uniform scale + offset, so what the stage shows inside the guide is what gets saved.
 *  - cropReducer(): every edit (drag, pinch, zoom / rotation sliders, arrow buttons, keyboard, Auto-fit,
 *    Reset) is an action; zooming and rotating pivot around the face (or the pinch centre), so the
 *    face doesn't run away. Results are always clamped to CAST_CROP_LIMITS.
 *  - gestureStep(): one pointer = move, two pointers = move + pinch-zoom around their midpoint.
 *  - keyToCropAction(): arrow keys move (Shift = bigger steps), + / − zoom, [ / ] rotate.
 *  - Zoom slider mapping (logarithmic: equal slider steps = equal zoom ratios).
 *  - castMetaSchema mirror + validateCastMeta(): what PUT /api/cast/:slot accepts as `meta`.
 *
 * Crop semantics (shared/cast.ts, process.ts): zoom 1 = the photo's height fills the head square; x / y =
 * where the photo centre lands relative to the square's centre, in head px (+x right, +y down);
 * rotation in degrees, clockwise on screen. They don't depend on the photo's pixel size, so a source
 * re-encoded smaller keeps its crop.
 */
import { z } from 'zod';
import { CAST_CROP_LIMITS, CAST_NAME_MAX, COSTUMES, HEAD_IMAGE, type CastCostume, type CastCrop } from '../../../../shared/cast.ts';
import { cleanLine } from '../../../../shared/validation.ts';
import { clampCrop, cropToMatrix, type Matrix2D } from '../../cast/process.ts';

export interface Point {
  x: number;
  y: number;
}

const S = HEAD_IMAGE.size;

// ---------------------------------------------------------------------------
// Stage geometry
// ---------------------------------------------------------------------------

/** Margin shown around the head square on the crop stage, as a fraction of the square. */
export const STAGE_MARGIN = 0.18;
/** The stage's side in head squares. */
export const STAGE_SPAN = 1 + 2 * STAGE_MARGIN;
/** The stage's viewBox in head px: [minX, minY, width, height] (for the SVG guide overlay). */
export const STAGE_VIEWBOX = [-STAGE_MARGIN * S, -STAGE_MARGIN * S, STAGE_SPAN * S, STAGE_SPAN * S] as const;

/** Head px per CSS px for a stage drawn `stageCss` CSS px wide. */
export function headPxPerCss(stageCss: number): number {
  return (STAGE_SPAN * S) / Math.max(1, stageCss);
}

/** A point on the stage (CSS px from its top-left corner) → head px (0..512 = the head square). */
export function stageToHead(p: Point, stageCss: number): Point {
  const u = headPxPerCss(stageCss);
  return { x: p.x * u - STAGE_MARGIN * S, y: p.y * u - STAGE_MARGIN * S };
}

/**
 * Source px → stage canvas px for a square stage canvas of `canvasPx` px: cropToMatrix at head size,
 * then scaled into the stage and shifted by the margin.
 */
export function stageMatrix(crop: CastCrop, srcWidth: number, srcHeight: number, canvasPx: number): Matrix2D {
  const m = cropToMatrix(crop, srcWidth, srcHeight, S);
  const q = canvasPx / (STAGE_SPAN * S);
  const t = STAGE_MARGIN * S * q;
  return { a: m.a * q, b: m.b * q, c: m.c * q, d: m.d * q, e: m.e * q + t, f: m.f * q + t };
}

/** Zoom / rotation pivot when no pointer says otherwise: the middle of the face (centre line, between hat and chin). */
export const FACE_ANCHOR: Point = { x: HEAD_IMAGE.centerX * S, y: ((HEAD_IMAGE.hatLine + HEAD_IMAGE.chinLine) / 2) * S };

// ---------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------

export type CropAction =
  /** Move the photo by (dx, dy) head px. */
  | { type: 'move'; dx: number; dy: number }
  /** Set the zoom, keeping the photo point under `anchor` (head px; default FACE_ANCHOR) in place. */
  | { type: 'zoom'; zoom: number; anchor?: Point }
  /** Multiply the zoom by `factor` around `anchor`. */
  | { type: 'zoomBy'; factor: number; anchor?: Point }
  /** Set the rotation (degrees) around `anchor`. */
  | { type: 'rotate'; rotation: number; anchor?: Point }
  /** Add `delta` degrees around `anchor`. */
  | { type: 'rotateBy'; delta: number; anchor?: Point }
  /** Replace the whole crop (Auto-fit, Reset, a new photo). */
  | { type: 'set'; crop: CastCrop };

const L = CAST_CROP_LIMITS;
const clampNum = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Photo centre in head px. */
const centreOf = (c: CastCrop): Point => ({ x: S / 2 + c.x, y: S / 2 + c.y });

function withZoom(c: CastCrop, zoom: number, anchor: Point): CastCrop {
  if (!Number.isFinite(zoom) || zoom <= 0) return c;
  const z = clampNum(zoom, L.zoom.min, L.zoom.max);
  const r = z / c.zoom;
  const p = centreOf(c);
  // The anchor stays put: P' = A + r·(P − A).
  return clampCrop({ ...c, zoom: z, x: anchor.x + r * (p.x - anchor.x) - S / 2, y: anchor.y + r * (p.y - anchor.y) - S / 2 });
}

function withRotation(c: CastCrop, rotation: number, anchor: Point): CastCrop {
  if (!Number.isFinite(rotation)) return c;
  const rot = clampNum(rotation, L.rotation.min, L.rotation.max);
  const th = ((rot - c.rotation) * Math.PI) / 180;
  const cos = Math.cos(th);
  const sin = Math.sin(th);
  const p = centreOf(c);
  const vx = p.x - anchor.x;
  const vy = p.y - anchor.y;
  // Clockwise on screen (y down), same as cropToMatrix: P' = A + R(Δ)·(P − A).
  return clampCrop({ ...c, rotation: rot, x: anchor.x + cos * vx - sin * vy - S / 2, y: anchor.y + sin * vx + cos * vy - S / 2 });
}

/** Apply one edit. Always returns a crop inside CAST_CROP_LIMITS. */
export function cropReducer(crop: CastCrop, action: CropAction): CastCrop {
  const c = clampCrop(crop);
  switch (action.type) {
    case 'move':
      if (!Number.isFinite(action.dx) || !Number.isFinite(action.dy)) return c;
      return clampCrop({ ...c, x: c.x + action.dx, y: c.y + action.dy });
    case 'zoom':
      return withZoom(c, action.zoom, action.anchor ?? FACE_ANCHOR);
    case 'zoomBy':
      return withZoom(c, c.zoom * action.factor, action.anchor ?? FACE_ANCHOR);
    case 'rotate':
      return withRotation(c, action.rotation, action.anchor ?? FACE_ANCHOR);
    case 'rotateBy':
      return withRotation(c, c.rotation + action.delta, action.anchor ?? FACE_ANCHOR);
    case 'set':
      return clampCrop(action.crop);
    default:
      return c;
  }
}

/** Apply several edits in order. */
export function applyCropActions(crop: CastCrop, actions: readonly CropAction[]): CastCrop {
  return actions.reduce(cropReducer, crop);
}

// ---------------------------------------------------------------------------
// Pointer gestures
// ---------------------------------------------------------------------------

/**
 * The edits for one pointer update on the stage: `prev` / `next` = the active pointers before and after
 * (stage CSS px, same order). One pointer drags; two pinch (zoom around their midpoint) and drag by the
 * midpoint's movement. Anything else (a pointer added / removed this step) does nothing.
 */
export function gestureStep(prev: readonly Point[], next: readonly Point[], stageCss: number): CropAction[] {
  if (prev.length !== next.length || prev.length === 0) return [];
  const u = headPxPerCss(stageCss);
  if (prev.length === 1) {
    const dx = (next[0].x - prev[0].x) * u;
    const dy = (next[0].y - prev[0].y) * u;
    return dx === 0 && dy === 0 ? [] : [{ type: 'move', dx, dy }];
  }
  const [a0, b0] = prev;
  const [a1, b1] = next;
  const mid0 = { x: (a0.x + b0.x) / 2, y: (a0.y + b0.y) / 2 };
  const mid1 = { x: (a1.x + b1.x) / 2, y: (a1.y + b1.y) / 2 };
  const d0 = Math.hypot(b0.x - a0.x, b0.y - a0.y);
  const d1 = Math.hypot(b1.x - a1.x, b1.y - a1.y);
  const actions: CropAction[] = [];
  const dx = (mid1.x - mid0.x) * u;
  const dy = (mid1.y - mid0.y) * u;
  if (dx !== 0 || dy !== 0) actions.push({ type: 'move', dx, dy });
  if (d0 > 4 && d1 > 4 && d1 !== d0) actions.push({ type: 'zoomBy', factor: d1 / d0, anchor: stageToHead(mid1, stageCss) });
  return actions;
}

// ---------------------------------------------------------------------------
// Keyboard + buttons
// ---------------------------------------------------------------------------

/** Step sizes for the arrow buttons / keys (head px), zoom keys (ratio) and rotation keys (degrees). */
export const NUDGE = { move: 2, moveBig: 16, button: 6, zoom: 1.04, rotate: 1, rotateBig: 5 } as const;

/**
 * Keyboard shortcuts on the crop stage: arrows move the photo (Shift = bigger steps), + / − zoom,
 * [ / ] rotate. null = not a crop key (let it through).
 */
export function keyToCropAction(key: string, shift = false): CropAction | null {
  const step = shift ? NUDGE.moveBig : NUDGE.move;
  switch (key) {
    case 'ArrowLeft':
      return { type: 'move', dx: -step, dy: 0 };
    case 'ArrowRight':
      return { type: 'move', dx: step, dy: 0 };
    case 'ArrowUp':
      return { type: 'move', dx: 0, dy: -step };
    case 'ArrowDown':
      return { type: 'move', dx: 0, dy: step };
    // Typing "+" usually needs Shift already, so the zoom keys have one step size.
    case '+':
    case '=':
      return { type: 'zoomBy', factor: NUDGE.zoom };
    case '-':
    case '_':
      return { type: 'zoomBy', factor: 1 / NUDGE.zoom };
    // Shift+[ / Shift+] arrive as { / } on most layouts.
    case '[':
    case '{':
      return { type: 'rotateBy', delta: -(shift || key === '{' ? NUDGE.rotateBig : NUDGE.rotate) };
    case ']':
    case '}':
      return { type: 'rotateBy', delta: shift || key === '}' ? NUDGE.rotateBig : NUDGE.rotate };
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Sliders + display
// ---------------------------------------------------------------------------

/** Zoom slider position (natural log of the zoom), so every slider step is the same zoom ratio. */
export const ZOOM_SLIDER = { min: Math.log(L.zoom.min), max: Math.log(L.zoom.max), step: 0.005 } as const;
export const zoomToSlider = (zoom: number) => Math.log(clampNum(zoom, L.zoom.min, L.zoom.max));
export const sliderToZoom = (v: number) => clampNum(Math.exp(v), L.zoom.min, L.zoom.max);

/** "145%" */
export function zoomText(zoom: number): string {
  return `${Math.round(zoom * 100)}%`;
}

/** "Straight", "3° clockwise", "2.5° anticlockwise" */
export function rotationText(rotation: number): string {
  const r = Math.round(rotation * 2) / 2;
  if (r === 0) return 'Straight';
  return `${Math.abs(r)}° ${r > 0 ? 'clockwise' : 'anticlockwise'}`;
}

/** A spoken summary of where the photo sits (screen-reader status after keyboard nudges). */
export function cropSummary(c: CastCrop): string {
  const h = Math.round(c.x);
  const v = Math.round(c.y);
  const horiz = h === 0 ? 'centred' : `${Math.abs(h)} ${h > 0 ? 'right' : 'left'}`;
  const vert = v === 0 ? 'centred' : `${Math.abs(v)} ${v > 0 ? 'down' : 'up'}`;
  return `Zoom ${zoomText(c.zoom)}, horizontal ${horiz}, vertical ${vert}, ${rotationText(c.rotation).toLowerCase()}`;
}

/** The crop as stored: rounded (so the saved head is rendered from exactly the stored numbers) and clamped. */
export function roundCrop(c: CastCrop): CastCrop {
  const r = (v: number, p: number) => Math.round(v * p) / p;
  const k = clampCrop(c);
  return clampCrop({ zoom: r(k.zoom, 10000), x: r(k.x, 100), y: r(k.y, 100), rotation: r(k.rotation, 100) });
}

/** Same crop within display precision (dirty check). */
export function sameCropish(a: CastCrop, b: CastCrop): boolean {
  return (
    Math.abs(a.zoom - b.zoom) < 5e-4 && Math.abs(a.x - b.x) < 0.05 && Math.abs(a.y - b.y) < 0.05 && Math.abs(a.rotation - b.rotation) < 0.05
  );
}

// ---------------------------------------------------------------------------
// Meta (PUT /api/cast/:slot)
// ---------------------------------------------------------------------------

const range = (lim: { min: number; max: number }) => z.number().min(lim.min).max(lim.max);

/** Mirror of the server's castMetaSchema (server/cast/routes.ts); tests keep the two in step. */
export const castMetaSchema = z.object({
  name: z
    .string()
    .transform(cleanLine)
    .pipe(z.string().max(CAST_NAME_MAX, `Names can be at most ${CAST_NAME_MAX} characters`))
    .optional(),
  costume: z.enum(COSTUMES).optional(),
  crop: z
    .object({
      zoom: range(L.zoom),
      x: range(L.offset),
      y: range(L.offset),
      rotation: range(L.rotation),
    })
    .optional(),
  removeBackground: z.boolean().optional(),
});

export interface CastMeta {
  name?: string;
  costume?: CastCostume;
  crop?: CastCrop;
  removeBackground?: boolean;
}

export type MetaCheck = { ok: true; meta: CastMeta } | { ok: false; errors: Partial<Record<keyof CastMeta, string>> };

/** Validate (and clean) a meta object before sending it; errors are keyed by field and safe to show. */
export function validateCastMeta(input: unknown): MetaCheck {
  const parsed = castMetaSchema.safeParse(input);
  if (parsed.success) return { ok: true, meta: parsed.data };
  const errors: Partial<Record<keyof CastMeta, string>> = {};
  for (const issue of parsed.error.issues) {
    const field = issue.path[0];
    if (field === 'name' || field === 'costume' || field === 'crop' || field === 'removeBackground') {
      errors[field] ??=
        field === 'name'
          ? issue.message.startsWith('Names')
            ? issue.message
            : 'Enter a valid name'
          : field === 'costume'
            ? 'Pick Santa or Elf'
            : field === 'crop'
              ? 'The photo position is out of range — try Auto-fit'
              : 'Invalid background setting';
    }
  }
  if (Object.keys(errors).length === 0) errors.crop = 'Some character settings are invalid';
  return { ok: false, errors };
}

/** The display name as the server will store it (cleaned like a nickname). */
export function cleanCastName(name: string): string {
  return cleanLine(name);
}
