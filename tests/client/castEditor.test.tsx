/**
 * Christmas cast editor (/cast, client/src/pages/cast/**).
 *
 *  - cropModel: stage geometry (stageMatrix = cropToMatrix scaled into the stage), the crop reducer
 *    (moves add up, zoom / rotation pivot around the face or the pinch centre and keep that photo point
 *    still, everything clamped to CAST_CROP_LIMITS), pointer gestures (drag, pinch), keyboard shortcuts,
 *    the logarithmic zoom slider, display texts, rounding, and meta validation (in step with the
 *    server's castMetaSchema).
 *  - photo: file checks, processPhoto (background removal + auto-fit wiring) on a synthetic portrait,
 *    savedPhoto, and canvas parity — paintHead() run on a small software canvas matches
 *    renderHeadRGBA (and a deliberately wrong transform does not), paintStage() uses stageMatrix.
 *  - castApi: the multipart body and the XHR upload (progress, success, server errors, 413).
 *  - Server-rendered states: the page (loading / error / ready, both themes), the cards, the editor
 *    body (loading / error / ready for a new or a saved photo / saving / save error), the presenter
 *    bar's "Edit cast" link (Christmas lobby only), the dashboard entry point and the /cast route.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { CAST_CROP_LIMITS, DEFAULT_CAST, DEFAULT_CAST_CROP, HEAD_IMAGE, type CastCrop, type CastMemberEditable } from '../../shared/cast.ts';
import type { HostView } from '../../shared/types.ts';
import { cropToMatrix, invertMatrix, applyMatrix, renderHeadRGBA, type RgbaImage } from '../../client/src/cast/process.ts';
import { headMaskImage } from '../../client/src/cast/headMask.ts';
import {
  applyCropActions,
  castMetaSchema,
  cleanCastName,
  cropReducer,
  cropSummary,
  FACE_ANCHOR,
  gestureStep,
  headPxPerCss,
  keyToCropAction,
  NUDGE,
  rotationText,
  roundCrop,
  sameCropish,
  sliderToZoom,
  STAGE_MARGIN,
  STAGE_SPAN,
  stageMatrix,
  stageToHead,
  validateCastMeta,
  ZOOM_SLIDER,
  zoomText,
  zoomToSlider,
  type CropAction,
  type Point,
} from '../../client/src/pages/cast/cropModel.ts';
import {
  CastPhotoError,
  FIT_HINT_TEXT,
  fitHints,
  headFill,
  HEAD_FILL_MIN,
  fitOf,
  hairOutsideFraction,
  HAIR_OUTSIDE_WARN,
  landmarksOf,
  hasTransparency,
  paintHead,
  paintStage,
  PICK_MAX_BYTES,
  processPhoto,
  savedPhoto,
  sourceOf,
  validateCastFile,
  type EditorPhoto,
  type PaintTarget,
} from '../../client/src/pages/cast/photo.ts';
import { castFormData, uploadCastMember } from '../../client/src/pages/cast/castApi.ts';
import { castMetaSchema as serverMetaSchema } from '../../server/cast/routes.ts';
import { ApiError } from '../../client/src/lib/api.ts';
import { resetTestTheme, setTestTheme } from './themeTestUtils.ts';
import CastPage, { CastPageView, type CastLoad } from '../../client/src/pages/cast/CastPage.tsx';
import { CastEditorBody, CAST_PRIVACY_LINE, REDUCED_MOTION_NOTE, type CastEditorBodyProps } from '../../client/src/pages/cast/CastEditorDialog.tsx';
import { CastCard } from '../../client/src/pages/cast/CastCard.tsx';
import { HostControlBar, hostPrimaryAction } from '../../client/src/pages/game/components/HostControlBar.tsx';
import DashboardPage from '../../client/src/pages/DashboardPage.tsx';
import { AuthProvider } from '../../client/src/lib/auth.tsx';
import { ToastProvider } from '../../client/src/ui/Toast.tsx';

const S = HEAD_IMAGE.size;

afterEach(() => resetTestTheme());

function render(node: ReactNode): string {
  const router = createMemoryRouter([{ path: '*', element: node }], { initialEntries: ['/cast'] });
  return renderToString(<RouterProvider router={router} />).replace(/<!-- -->/g, '');
}

const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;

/** Head-px position of source point (sx, sy) under a crop. */
const headOf = (crop: CastCrop, w: number, h: number, sx: number, sy: number) => applyMatrix(cropToMatrix(crop, w, h, S), sx, sy);
/** Source point under head-px (hx, hy). */
const sourceAt = (crop: CastCrop, w: number, h: number, p: Point) => applyMatrix(invertMatrix(cropToMatrix(crop, w, h, S)), p.x, p.y);

// ---------------------------------------------------------------------------
// cropModel — stage geometry
// ---------------------------------------------------------------------------

describe('crop stage geometry', () => {
  const crop: CastCrop = { zoom: 1.7, x: -12, y: 140, rotation: 8 };

  it('stageMatrix is cropToMatrix scaled into the stage and shifted by the margin', () => {
    const W = 600;
    const H = 800;
    const px = 700;
    const q = px / (STAGE_SPAN * S);
    const m = stageMatrix(crop, W, H, px);
    for (const [sx, sy] of [
      [0, 0],
      [W, 0],
      [W / 2, H / 2],
      [123, 456],
    ] as const) {
      const [hx, hy] = headOf(crop, W, H, sx, sy);
      const [cx, cy] = applyMatrix(m, sx, sy);
      expect(near(cx, (hx + STAGE_MARGIN * S) * q, 1e-6)).toBe(true);
      expect(near(cy, (hy + STAGE_MARGIN * S) * q, 1e-6)).toBe(true);
    }
  });

  it('the head square sits in the middle of the stage, framed by the margin', () => {
    // A stage 300 CSS px wide: head (0,0) is STAGE_MARGIN of the way in, head (512,512) as far from the end.
    const css = 300;
    const inset = (css * STAGE_MARGIN) / STAGE_SPAN;
    const tl = stageToHead({ x: inset, y: inset }, css);
    const br = stageToHead({ x: css - inset, y: css - inset }, css);
    expect(near(tl.x, 0, 1e-9) && near(tl.y, 0, 1e-9)).toBe(true);
    expect(near(br.x, S, 1e-9) && near(br.y, S, 1e-9)).toBe(true);
    expect(near(headPxPerCss(css), (STAGE_SPAN * S) / css)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// cropModel — reducer
// ---------------------------------------------------------------------------

describe('cropReducer', () => {
  const W = 640;
  const H = 860;
  const base: CastCrop = { zoom: 1.9, x: -4, y: 180, rotation: 0 };

  it('moves add up and are clamped to the offset limits', () => {
    const c = applyCropActions(base, [
      { type: 'move', dx: 10, dy: -5 },
      { type: 'move', dx: 2.5, dy: 1 },
    ]);
    expect(c).toEqual({ ...base, x: 8.5, y: 176 });
    const far = cropReducer(base, { type: 'move', dx: 1e6, dy: -1e6 });
    expect(far.x).toBe(CAST_CROP_LIMITS.offset.max);
    expect(far.y).toBe(CAST_CROP_LIMITS.offset.min);
    expect(cropReducer(base, { type: 'move', dx: Number.NaN, dy: 3 })).toEqual(base);
  });

  it('zooming keeps the photo point under the face anchor (default) or the given anchor still', () => {
    for (const anchor of [undefined, { x: 100, y: 400 }, { x: -30, y: 50 }]) {
      const a = anchor ?? FACE_ANCHOR;
      const before = sourceAt(base, W, H, a);
      const z = cropReducer(base, { type: 'zoom', zoom: 2.6, anchor });
      expect(z.zoom).toBe(2.6);
      const after = sourceAt(z, W, H, a);
      expect(near(before[0], after[0], 1e-6) && near(before[1], after[1], 1e-6)).toBe(true);
    }
    // zoomBy multiplies.
    expect(cropReducer(base, { type: 'zoomBy', factor: 2 }).zoom).toBeCloseTo(3.8, 10);
  });

  it('zoom is clamped and the anchor stays still with the clamped ratio', () => {
    const z = cropReducer(base, { type: 'zoom', zoom: 50 });
    expect(z.zoom).toBe(CAST_CROP_LIMITS.zoom.max);
    const a = sourceAt(base, W, H, FACE_ANCHOR);
    const b = sourceAt(z, W, H, FACE_ANCHOR);
    expect(near(a[0], b[0], 1e-6) && near(a[1], b[1], 1e-6)).toBe(true);
    expect(cropReducer(base, { type: 'zoom', zoom: 0.01 }).zoom).toBe(CAST_CROP_LIMITS.zoom.min);
    expect(cropReducer(base, { type: 'zoom', zoom: -1 })).toEqual(base);
    expect(cropReducer(base, { type: 'zoomBy', factor: Number.POSITIVE_INFINITY })).toEqual(base);
  });

  it('rotating pivots around the anchor (clockwise on screen) and is clamped to ±45°', () => {
    const anchor = { x: 300, y: 260 };
    const before = sourceAt(base, W, H, anchor);
    const r = cropReducer(base, { type: 'rotate', rotation: 20, anchor });
    expect(r.rotation).toBe(20);
    const after = sourceAt(r, W, H, anchor);
    expect(near(before[0], after[0], 1e-6) && near(before[1], after[1], 1e-6)).toBe(true);
    // Clockwise: a point to the right of the face anchor moves down.
    const right = sourceAt(base, W, H, { x: FACE_ANCHOR.x + 100, y: FACE_ANCHOR.y });
    const rot = cropReducer(base, { type: 'rotateBy', delta: 10 });
    const [, yAfter] = headOf(rot, W, H, right[0], right[1]);
    expect(yAfter).toBeGreaterThan(FACE_ANCHOR.y + 10);
    expect(cropReducer(base, { type: 'rotate', rotation: 90 }).rotation).toBe(45);
    expect(cropReducer(base, { type: 'rotateBy', delta: -400 }).rotation).toBe(-45);
  });

  it('set replaces and clamps; out-of-range input crops come back inside the limits', () => {
    expect(cropReducer(base, { type: 'set', crop: DEFAULT_CAST_CROP })).toEqual(DEFAULT_CAST_CROP);
    const wild = cropReducer({ zoom: 99, x: -9e9, y: Number.NaN, rotation: 1000 }, { type: 'move', dx: 0, dy: 0 });
    expect(wild).toEqual({ zoom: 6, x: CAST_CROP_LIMITS.offset.min, y: 0, rotation: 45 });
  });
});

// ---------------------------------------------------------------------------
// cropModel — gestures, keys, sliders, texts
// ---------------------------------------------------------------------------

describe('pointer gestures', () => {
  const css = (STAGE_SPAN * S) / 2; // exactly 2 head px per CSS px
  it('one pointer drags in head px', () => {
    expect(headPxPerCss(css)).toBeCloseTo(2, 10);
    const [step] = gestureStep([{ x: 10, y: 10 }], [{ x: 15, y: 7 }], css) as Extract<CropAction, { type: 'move' }>[];
    expect(step.type).toBe('move');
    expect(step.dx).toBeCloseTo(10, 9);
    expect(step.dy).toBeCloseTo(-6, 9);
    expect(gestureStep([{ x: 10, y: 10 }], [{ x: 10, y: 10 }], css)).toEqual([]);
  });

  it('two pointers pinch-zoom around their midpoint (the photo point there stays under the fingers)', () => {
    const W = 500;
    const H = 700;
    const c0: CastCrop = { zoom: 1.5, x: 0, y: 100, rotation: 0 };
    const prev = [
      { x: 150, y: 180 },
      { x: 210, y: 180 },
    ];
    const next = [
      { x: 120, y: 180 },
      { x: 240, y: 180 },
    ];
    const actions = gestureStep(prev, next, css);
    expect(actions.find((a) => a.type === 'zoomBy')).toMatchObject({ type: 'zoomBy', factor: 2 });
    const c1 = applyCropActions(c0, actions);
    expect(c1.zoom).toBeCloseTo(3, 10);
    const mid = stageToHead({ x: 180, y: 180 }, css);
    const a = sourceAt(c0, W, H, mid);
    const b = sourceAt(c1, W, H, mid);
    expect(near(a[0], b[0], 1e-6) && near(a[1], b[1], 1e-6)).toBe(true);
    // Moving both fingers together drags.
    const drag = gestureStep(next, next.map((p) => ({ x: p.x + 5, y: p.y - 5 })), css);
    expect(drag).toHaveLength(1);
    const mv = drag[0] as Extract<CropAction, { type: 'move' }>;
    expect(mv.type).toBe('move');
    expect(mv.dx).toBeCloseTo(10, 9);
    expect(mv.dy).toBeCloseTo(-10, 9);
  });

  it('a pointer added or removed in the same step does nothing', () => {
    expect(gestureStep([{ x: 1, y: 1 }], [{ x: 1, y: 1 }, { x: 5, y: 5 }], css)).toEqual([]);
    expect(gestureStep([], [], css)).toEqual([]);
  });
});

describe('keyboard shortcuts', () => {
  it('arrows move (Shift = bigger steps), + / − zoom, [ / ] rotate; other keys pass', () => {
    expect(keyToCropAction('ArrowLeft')).toEqual({ type: 'move', dx: -NUDGE.move, dy: 0 });
    expect(keyToCropAction('ArrowRight', true)).toEqual({ type: 'move', dx: NUDGE.moveBig, dy: 0 });
    expect(keyToCropAction('ArrowUp')).toEqual({ type: 'move', dx: 0, dy: -NUDGE.move });
    expect(keyToCropAction('ArrowDown', true)).toEqual({ type: 'move', dx: 0, dy: NUDGE.moveBig });
    expect(keyToCropAction('+', true)).toEqual({ type: 'zoomBy', factor: NUDGE.zoom });
    expect(keyToCropAction('=')).toEqual({ type: 'zoomBy', factor: NUDGE.zoom });
    expect(keyToCropAction('-')).toEqual({ type: 'zoomBy', factor: 1 / NUDGE.zoom });
    expect(keyToCropAction('[')).toEqual({ type: 'rotateBy', delta: -NUDGE.rotate });
    expect(keyToCropAction('}', true)).toEqual({ type: 'rotateBy', delta: NUDGE.rotateBig });
    expect(keyToCropAction(']', true)).toEqual({ type: 'rotateBy', delta: NUDGE.rotateBig });
    for (const key of ['a', 'Enter', ' ', 'Tab', 'Escape', 'Home']) expect(keyToCropAction(key)).toBeNull();
    expect(NUDGE.moveBig).toBeGreaterThan(NUDGE.move);
  });
});

describe('sliders and texts', () => {
  it('the zoom slider is logarithmic and round-trips inside the limits', () => {
    expect(ZOOM_SLIDER.min).toBeCloseTo(Math.log(CAST_CROP_LIMITS.zoom.min), 12);
    expect(ZOOM_SLIDER.max).toBeCloseTo(Math.log(CAST_CROP_LIMITS.zoom.max), 12);
    for (const z of [0.2, 0.5, 1, 1.936, 3, 6]) expect(sliderToZoom(zoomToSlider(z))).toBeCloseTo(z, 10);
    // Equal slider distances = equal zoom ratios.
    expect(sliderToZoom(zoomToSlider(1) + 0.5) / 1).toBeCloseTo(sliderToZoom(zoomToSlider(2) + 0.5) / 2, 10);
    expect(sliderToZoom(99)).toBe(6);
    expect(zoomToSlider(100)).toBeCloseTo(Math.log(6), 12);
  });

  it('display texts', () => {
    expect(zoomText(1.936)).toBe('194%');
    expect(rotationText(0)).toBe('Straight');
    expect(rotationText(0.2)).toBe('Straight');
    expect(rotationText(3)).toBe('3° clockwise');
    expect(rotationText(-2.5)).toBe('2.5° anticlockwise');
    expect(cropSummary({ zoom: 2, x: -10.4, y: 181, rotation: 0 })).toBe('Zoom 200%, horizontal 10 left, vertical 181 down, straight');
    expect(cropSummary(DEFAULT_CAST_CROP)).toBe('Zoom 100%, horizontal centred, vertical centred, straight');
  });

  it('roundCrop keeps stored precision and the limits; sameCropish ignores sub-display noise', () => {
    expect(roundCrop({ zoom: 1.93649, x: -4.3333, y: 181.0999, rotation: 2.3456 })).toEqual({ zoom: 1.9365, x: -4.33, y: 181.1, rotation: 2.35 });
    expect(roundCrop({ zoom: 7, x: 2000, y: -2000, rotation: -50 })).toEqual({ zoom: 6, x: 1536, y: -1536, rotation: -45 });
    expect(sameCropish({ zoom: 1.9, x: 1, y: 2, rotation: 0 }, { zoom: 1.90001, x: 1.01, y: 2, rotation: 0.01 })).toBe(true);
    expect(sameCropish({ zoom: 1.9, x: 1, y: 2, rotation: 0 }, { zoom: 1.9, x: 1.5, y: 2, rotation: 0 })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Meta validation
// ---------------------------------------------------------------------------

describe('meta validation (PUT /api/cast/:slot)', () => {
  const inputs: unknown[] = [
    {},
    { name: '  Santa   Sam ' },
    { name: 'x'.repeat(24) },
    { name: 'x'.repeat(25) },
    { name: 'a​b' },
    { name: 42 },
    { costume: 'santa' },
    { costume: 'elf' },
    { costume: 'reindeer' },
    { crop: { zoom: 1.9, x: -4.3, y: 181.1, rotation: 0 } },
    { crop: { zoom: 0.1, x: 0, y: 0, rotation: 0 } },
    { crop: { zoom: 1, x: 2000, y: 0, rotation: 0 } },
    { crop: { zoom: 1, x: 0, y: 0, rotation: 46 } },
    { crop: { zoom: Number.NaN, x: 0, y: 0, rotation: 0 } },
    { crop: { zoom: 1, x: 0, y: 0 } },
    { removeBackground: true },
    { removeBackground: 'yes' },
    { name: 'Elf Ellie', costume: 'elf', crop: { zoom: 2, x: 1, y: 2, rotation: -3 }, removeBackground: false },
  ];

  it('accepts and cleans exactly what the server accepts', () => {
    for (const input of inputs) {
      const client = castMetaSchema.safeParse(input);
      const server = serverMetaSchema.safeParse(input);
      expect(client.success, JSON.stringify(input)).toBe(server.success);
      if (client.success && server.success) expect(client.data).toEqual(server.data);
      expect(validateCastMeta(input).ok).toBe(server.success);
    }
  });

  it('errors are per field and readable', () => {
    const name = validateCastMeta({ name: 'x'.repeat(30) });
    expect(name).toEqual({ ok: false, errors: { name: 'Names can be at most 24 characters' } });
    const bad = validateCastMeta({ costume: 'reindeer', crop: { zoom: 9, x: 0, y: 0, rotation: 0 } });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors.costume).toBe('Pick Santa or Elf');
      expect(bad.errors.crop).toMatch(/Auto-fit/);
    }
    expect(validateCastMeta({ name: '  Sam  ' })).toEqual({ ok: true, meta: { name: 'Sam' } });
    expect(cleanCastName('  Jolly ​  Holly ')).toBe('Jolly Holly');
  });
});

// ---------------------------------------------------------------------------
// photo.ts
// ---------------------------------------------------------------------------

/** Synthetic head-and-shoulders portrait on a plain light wall. */
function portrait(w = 120, h = 160): RgbaImage {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let c = [236, 237, 239];
      const inHair = ((x - 60) / 30) ** 2 + ((y - 58) / 30) ** 2 <= 1;
      const inFace = ((x - 60) / 22) ** 2 + ((y - 74) / 28) ** 2 <= 1;
      const inShirt = y > 112 && Math.abs(x - 60) < 22 + (y - 112) * 1.4;
      if (inShirt) c = [70, 84, 120];
      if (inHair) c = [32, 26, 24];
      if (inFace && y > 52) c = [222, 170, 138];
      const o = (y * w + x) * 4;
      data[o] = c[0];
      data[o + 1] = c[1];
      data[o + 2] = c[2];
      data[o + 3] = 255;
    }
  }
  return { data, width: w, height: h };
}

describe('photo processing wiring', () => {
  it('validateCastFile rejects non-images, SVG, empty and huge files', () => {
    const code = (f: { type?: string; size?: number } | null) => {
      try {
        validateCastFile(f);
        return 'ok';
      } catch (err) {
        expect(err).toBeInstanceOf(CastPhotoError);
        return (err as CastPhotoError).code;
      }
    };
    expect(code({ type: 'image/jpeg', size: 2_000_000 })).toBe('ok');
    expect(code({ type: '', size: 2_000_000 })).toBe('ok'); // e.g. HEIC on Windows: try to decode
    expect(code({ type: 'application/pdf', size: 10 })).toBe('type');
    expect(code({ type: 'image/svg+xml', size: 10 })).toBe('type');
    expect(code({ type: 'image/png', size: 0 })).toBe('empty');
    expect(code(null)).toBe('empty');
    expect(code({ type: 'image/png', size: PICK_MAX_BYTES + 1 })).toBe('size');
  });

  it('processPhoto removes a plain wall, keeps the person and auto-fits both versions', () => {
    const p = processPhoto(portrait());
    expect(p.origin).toBe('upload');
    expect(p.confident).toBe(true);
    expect(p.cutout).not.toBeNull();
    const cut = p.cutout!;
    expect(cut.data[3]).toBe(0); // top-left corner: wall → transparent
    expect(cut.data[(74 * cut.width + 60) * 4 + 3]).toBe(255); // middle of the face: kept
    expect(hasTransparency(cut)).toBe(true);
    expect(hasTransparency(p.original)).toBe(false);
    for (const crop of [p.fit.original, p.fit.cutout!]) {
      for (const k of ['zoom', 'x', 'y', 'rotation'] as const) expect(Number.isFinite(crop[k])).toBe(true);
      // The face centre lands near the head square's centre line, between hat and chin.
      const [hx, hy] = headOf(crop, cut.width, cut.height, 60, 74);
      expect(Math.abs(hx - S / 2)).toBeLessThan(S * 0.15);
      expect(hy).toBeGreaterThan(S * HEAD_IMAGE.hatLine);
      expect(hy).toBeLessThan(S * HEAD_IMAGE.chinLine);
    }
    expect(sourceOf(p, true)).toBe(cut);
    expect(sourceOf(p, false)).toBe(p.original);
    expect(fitOf(p, true)).toBe(p.fit.cutout);
    expect(fitOf(p, false)).toBe(p.fit.original);
  });

  it('placement hints: none at the auto-fit; chin under the collar, forehead under the hat, hair cut off when far off', () => {
    const p = processPhoto(portrait());
    const src = p.cutout!;
    const lm = landmarksOf(p, true);
    expect(lm.method).not.toBe('default');
    const fit = fitOf(p, true);
    const at = (a: CropAction | null) => fitHints(src, lm, a ? cropReducer(fit, a) : fit, 'hair');
    expect(at(null)).toEqual([]);
    expect(at({ type: 'move', dx: 0, dy: 60 })).toContain('chin');
    expect(at({ type: 'move', dx: 0, dy: -60 })).toContain('forehead');
    expect(at({ type: 'zoomBy', factor: 1.4 })).toEqual(expect.arrayContaining(['chin', 'forehead']));
    expect(at({ type: 'move', dx: 200, dy: 0 })).toContain('hair');
    expect(hairOutsideFraction(src, fit, 'hair')).toBeLessThanOrEqual(HAIR_OUTSIDE_WARN);
    expect(hairOutsideFraction(src, cropReducer(fit, { type: 'zoomBy', factor: 2.2 }), 'hair')).toBeGreaterThan(HAIR_OUTSIDE_WARN);
    // Opaque photo: no silhouette to judge hair by; landmark hints still work. No landmarks: no landmark hints.
    expect(hairOutsideFraction(p.original, cropReducer(fit, { type: 'zoomBy', factor: 3 }), 'face')).toBe(0);
    expect(fitHints(src, null, cropReducer(fit, { type: 'move', dx: 0, dy: 60 }), 'hair')).not.toContain('chin');
    expect(fitHints(src, { ...lm, method: 'default' }, cropReducer(fit, { type: 'move', dx: 0, dy: 60 }), 'hair')).toEqual([]);
  });

  it("an (almost) empty head is caught: 'empty' comes alone (the dialog then holds Save back)", () => {
    const p = processPhoto(portrait());
    const src = p.cutout!;
    const lm = landmarksOf(p, true);
    const fit = fitOf(p, true);
    expect(headFill(src, fit, 'hair')).toBeGreaterThan(0.25);
    expect(fitHints(src, lm, fit, 'hair')).not.toContain('empty');
    expect(headFill(p.original, fit, 'face')).toBeGreaterThan(0.9); // opaque photo covering the square
    // Background removal took the whole person away (a busy photo switched to "remove"): nothing left.
    const blank = { width: src.width, height: src.height, data: new Uint8ClampedArray(src.data.length) };
    expect(headFill(blank, fit, 'hair')).toBe(0);
    expect(fitHints(blank, lm, fit, 'hair')).toEqual(['empty']);
    expect(fitHints(blank, null, fit, 'hair')).toEqual(['empty']);
    // A 3 × 500 sliver, or the photo pushed out of the square.
    const strip = { width: 3, height: 500, data: new Uint8ClampedArray(3 * 500 * 4).fill(255) };
    expect(headFill(strip, DEFAULT_CAST_CROP, 'hair')).toBeLessThan(HEAD_FILL_MIN);
    expect(fitHints(strip, null, DEFAULT_CAST_CROP, 'hair')).toEqual(['empty']);
    expect(fitHints(src, lm, cropReducer(fit, { type: 'move', dx: 1500, dy: 0 }), 'hair')).toEqual(['empty']);
  });

  it('a saved source is re-edited as-is (no second cut-out; the toggle has nothing to switch)', () => {
    const p: EditorPhoto = savedPhoto(processPhoto(portrait()).cutout!, true);
    expect(p.origin).toBe('saved');
    expect(p.cutout).toBeNull();
    expect(sourceOf(p, true)).toBe(p.original);
    expect(sourceOf(p, false)).toBe(p.original);
    expect(fitOf(p, true)).toBe(p.fit.original);
  });
});

// ---------------------------------------------------------------------------
// Canvas parity: paintHead on a software canvas vs renderHeadRGBA
// ---------------------------------------------------------------------------

/** Minimal 2D canvas: setTransform / clearRect / drawImage (nearest sample at pixel centres) with
 * 'source-over' and 'destination-in', premultiplied internally. Records calls. */
class SoftCanvas implements PaintTarget<RgbaImage> {
  px: Float64Array;
  m = [1, 0, 0, 1, 0, 0];
  globalCompositeOperation = 'source-over';
  imageSmoothingEnabled = false;
  imageSmoothingQuality = 'low';
  calls: string[] = [];
  width: number;
  height: number;
  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.px = new Float64Array(width * height * 4);
  }
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number) {
    this.m = [a, b, c, d, e, f];
    this.calls.push(`setTransform(${[a, b, c, d, e, f].map((v) => +v.toFixed(6)).join(',')})`);
  }
  clearRect() {
    this.px.fill(0);
    this.calls.push('clearRect');
  }
  drawImage(img: RgbaImage, dx: number, dy: number) {
    this.calls.push(`drawImage(${img.width}x${img.height},${this.globalCompositeOperation})`);
    const [a, b, c, d, e, f] = this.m;
    const inv = invertMatrix({ a, b, c, d, e: e + a * dx + c * dy, f: f + b * dx + d * dy });
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        const [sx, sy] = applyMatrix(inv, x + 0.5, y + 0.5);
        const ix = Math.floor(sx);
        const iy = Math.floor(sy);
        let r = 0;
        let g = 0;
        let bl = 0;
        let al = 0;
        if (ix >= 0 && iy >= 0 && ix < img.width && iy < img.height) {
          const o = (iy * img.width + ix) * 4;
          al = img.data[o + 3] / 255;
          r = img.data[o] * al;
          g = img.data[o + 1] * al;
          bl = img.data[o + 2] * al;
        }
        const o = (y * this.width + x) * 4;
        if (this.globalCompositeOperation === 'destination-in') {
          for (let k = 0; k < 4; k++) this.px[o + k] *= al;
        } else {
          const keep = 1 - al;
          this.px[o] = r + this.px[o] * keep;
          this.px[o + 1] = g + this.px[o + 1] * keep;
          this.px[o + 2] = bl + this.px[o + 2] * keep;
          this.px[o + 3] = al + this.px[o + 3] * keep;
        }
      }
    }
  }
  /** Straight-alpha 8-bit result. */
  image(): RgbaImage {
    const data = new Uint8ClampedArray(this.width * this.height * 4);
    for (let i = 0; i < this.width * this.height; i++) {
      const al = this.px[i * 4 + 3];
      data[i * 4 + 3] = Math.round(al * 255);
      if (al > 0) for (let k = 0; k < 3; k++) data[i * 4 + k] = Math.round(this.px[i * 4 + k] / al);
    }
    return { data, width: this.width, height: this.height };
  }
}

/** 40×60 source: four colour blocks, the left 8 columns transparent (a removed background). */
function blocks(): RgbaImage {
  const w = 40;
  const h = 60;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const c = y < 30 ? (x < 20 ? [220, 40, 50] : [40, 160, 70]) : x < 20 ? [250, 210, 60] : [40, 90, 220];
      data[o] = c[0];
      data[o + 1] = c[1];
      data[o + 2] = c[2];
      data[o + 3] = x < 8 ? 0 : 255;
    }
  }
  return { data, width: w, height: h };
}

/** Fraction of pixels whose alpha differs by > 40, or whose colour differs by > 40 where both are opaque-ish. */
function mismatch(p: RgbaImage, q: RgbaImage): number {
  let bad = 0;
  const n = p.width * p.height;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const aP = p.data[o + 3];
    const aQ = q.data[o + 3];
    let off = Math.abs(aP - aQ) > 40;
    if (!off && aP > 128 && aQ > 128) for (let k = 0; k < 3; k++) off ||= Math.abs(p.data[o + k] - q.data[o + k]) > 40;
    if (off) bad++;
  }
  return bad / n;
}

describe('canvas parity with renderHeadRGBA', () => {
  const src = blocks();
  const N = 64;
  const mask = headMaskImage(N, 'hair') as RgbaImage;
  const crop: CastCrop = { zoom: 1.35, x: 9, y: -18, rotation: 12 };

  it('paintHead = cropToMatrix transform, then the head mask with destination-in', () => {
    const soft = new SoftCanvas(N, N);
    paintHead(soft, src, src.width, src.height, crop, N, mask);
    const m = cropToMatrix(crop, src.width, src.height, N);
    expect(soft.calls).toEqual([
      'setTransform(1,0,0,1,0,0)',
      'clearRect',
      `setTransform(${[m.a, m.b, m.c, m.d, m.e, m.f].map((v) => +v.toFixed(6)).join(',')})`,
      'drawImage(40x60,source-over)',
      'setTransform(1,0,0,1,0,0)',
      'drawImage(64x64,destination-in)',
    ]);
    expect(soft.globalCompositeOperation).toBe('source-over');
  });

  it('matches renderHeadRGBA pixel for pixel away from edges (photo alpha × mask included)', () => {
    const ref = renderHeadRGBA(src, crop, N, { maskShape: 'hair' });
    const soft = new SoftCanvas(N, N);
    paintHead(soft, src, src.width, src.height, crop, N, mask);
    const got = soft.image();
    expect(mismatch(got, ref)).toBeLessThan(0.04);
    // The transparent strip and the mask really are applied: some pixels are clear, some opaque.
    let clear = 0;
    let solid = 0;
    for (let i = 3; i < got.data.length; i += 4) (got.data[i] === 0 ? clear++ : got.data[i] === 255 && solid++);
    expect(clear).toBeGreaterThan(N * 4);
    expect(solid).toBeGreaterThan(N * 4);
    // Sensitivity: a mirrored rotation or a shifted photo is caught.
    for (const wrong of [{ ...crop, rotation: -crop.rotation }, { ...crop, x: crop.x + 40 }]) {
      const w = new SoftCanvas(N, N);
      paintHead(w, src, src.width, src.height, wrong, N, mask);
      expect(mismatch(w.image(), ref)).toBeGreaterThan(0.1);
    }
  });

  it('without the mask it matches renderHeadRGBA({ mask: false })', () => {
    const ref = renderHeadRGBA(src, crop, N, { mask: false });
    const soft = new SoftCanvas(N, N);
    paintHead(soft, src, src.width, src.height, crop, N, null);
    // Nearest vs bilinear only differ along the photo / colour-block edges (more of them show unmasked).
    expect(mismatch(soft.image(), ref)).toBeLessThan(0.07);
  });

  it('paintStage draws the photo with stageMatrix', () => {
    const soft = new SoftCanvas(80, 80);
    paintStage(soft, src, src.width, src.height, crop, 80);
    const m = stageMatrix(crop, src.width, src.height, 80);
    expect(soft.calls).toContain(`setTransform(${[m.a, m.b, m.c, m.d, m.e, m.f].map((v) => +v.toFixed(6)).join(',')})`);
    expect(soft.calls.filter((c) => c.startsWith('drawImage'))).toEqual(['drawImage(40x60,source-over)']);
    // The head square inside the stage shows the same picture as the head render (scaled).
    const ref = renderHeadRGBA(src, crop, S, { mask: false });
    const img = soft.image();
    const inset = (80 * STAGE_MARGIN) / STAGE_SPAN;
    const scale = (80 - 2 * inset) / S;
    let off = 0;
    let n = 0;
    for (let y = Math.ceil(inset) + 2; y < 80 - inset - 2; y += 3) {
      for (let x = Math.ceil(inset) + 2; x < 80 - inset - 2; x += 3) {
        const hx = Math.floor((x + 0.5 - inset) / scale);
        const hy = Math.floor((y + 0.5 - inset) / scale);
        const a = img.data[(y * 80 + x) * 4 + 3];
        const b = ref.data[(hy * S + hx) * 4 + 3];
        n++;
        if (Math.abs(a - b) > 128) off++;
      }
    }
    expect(off / n).toBeLessThan(0.08);
  });
});

// ---------------------------------------------------------------------------
// castApi
// ---------------------------------------------------------------------------

describe('cast API client', () => {
  const member: CastMemberEditable = {
    slot: 1,
    name: 'Sam',
    costume: 'santa',
    headUrl: '/media/abc.png',
    sourceUrl: '/media/def.png',
    crop: { zoom: 1.9, x: -4, y: 181, rotation: 0 },
    removeBackground: true,
    updatedAt: 1,
  };

  it('the multipart body: meta first (JSON), then source and head files', async () => {
    const form = castFormData({
      meta: { crop: member.crop, removeBackground: true },
      source: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
      head: new Blob([new Uint8Array([4])], { type: 'image/png' }),
    });
    const entries = [...form.entries()];
    expect(entries.map(([k]) => k)).toEqual(['meta', 'source', 'head']);
    expect(JSON.parse(entries[0][1] as string)).toEqual({ crop: member.crop, removeBackground: true });
    expect((entries[1][1] as File).name).toBe('source.png');
    expect((entries[2][1] as File).name).toBe('head.png');
    const jpeg = castFormData({ meta: {}, source: new Blob([new Uint8Array([1])], { type: 'image/jpeg' }) });
    expect(([...jpeg.entries()][1][1] as File).name).toBe('source.jpg');
    expect([...castFormData({ meta: { name: 'x' } }).keys()]).toEqual(['meta']);
  });

  class FakeXHR {
    static last: FakeXHR | null = null;
    method = '';
    url = '';
    headers: Record<string, string> = {};
    withCredentials = false;
    status = 0;
    responseText = '';
    body: unknown = null;
    upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onabort: (() => void) | null = null;
    constructor() {
      FakeXHR.last = this;
    }
    open(method: string, url: string) {
      this.method = method;
      this.url = url;
    }
    setRequestHeader(k: string, v: string) {
      this.headers[k] = v;
    }
    send(body: unknown) {
      this.body = body;
    }
    abort() {
      this.onabort?.();
    }
    respond(status: number, body: unknown) {
      this.status = status;
      this.responseText = typeof body === 'string' ? body : JSON.stringify(body);
      this.onload?.();
    }
  }

  afterEach(() => vi.unstubAllGlobals());

  it('PUTs with the CSRF header and cookies, reports progress, resolves the saved member', async () => {
    vi.stubGlobal('XMLHttpRequest', FakeXHR);
    const progress: number[] = [];
    const p = uploadCastMember(2, { meta: { crop: member.crop }, head: new Blob([new Uint8Array([1])], { type: 'image/png' }) }, (f) => progress.push(f));
    const xhr = FakeXHR.last!;
    expect(xhr.method).toBe('PUT');
    expect(xhr.url).toBe('/api/cast/2');
    expect(xhr.headers['X-Requested-With']).toBe('rally');
    expect(xhr.withCredentials).toBe(true);
    expect(xhr.body).toBeInstanceOf(FormData);
    xhr.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 200 });
    xhr.upload.onprogress?.({ lengthComputable: true, loaded: 200, total: 200 });
    xhr.respond(200, { member: { ...member, slot: 2 } });
    await expect(p).resolves.toEqual({ ...member, slot: 2 });
    expect(progress).toEqual([0.25, 1]);
  });

  it("rejects with the server's message, a friendly 413, and a network error", async () => {
    vi.stubGlobal('XMLHttpRequest', FakeXHR);
    const bad = uploadCastMember(1, { meta: {} });
    FakeXHR.last!.respond(400, { error: { code: 'head_required', message: 'Send the rendered head image' } });
    await expect(bad).rejects.toMatchObject({ status: 400, code: 'head_required', message: 'Send the rendered head image' });

    const big = uploadCastMember(1, { meta: {} });
    FakeXHR.last!.respond(413, '<html>Too large</html>');
    const err = await big.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).message).toMatch(/too large/i);

    const net = uploadCastMember(1, { meta: {} });
    FakeXHR.last!.onerror?.();
    await expect(net).rejects.toMatchObject({ code: 'network' });

    const ctrl = new AbortController();
    const aborted = uploadCastMember(1, { meta: {} }, undefined, ctrl.signal);
    ctrl.abort();
    await expect(aborted).rejects.toMatchObject({ code: 'aborted' });
  });
});

// ---------------------------------------------------------------------------
// Server-rendered UI states
// ---------------------------------------------------------------------------

const photoMember: CastMemberEditable = {
  slot: 1,
  name: 'Santa Sam',
  costume: 'santa',
  headUrl: '/media/head1.png',
  sourceUrl: '/media/src1.png',
  crop: { zoom: 1.936, x: -4.3, y: 181.1, rotation: 0 },
  removeBackground: true,
  updatedAt: Date.now() - 60_000,
};
const defaultMember: CastMemberEditable = {
  ...DEFAULT_CAST[1],
  sourceUrl: null,
  crop: { ...DEFAULT_CAST_CROP },
  removeBackground: true,
  updatedAt: null,
};

const noop = () => {};
const noopAsync = async () => {};

function pageView(cast: CastLoad, christmas = true): string {
  return render(
    <CastPageView
      cast={cast}
      christmas={christmas}
      heroPaused={false}
      onHeroPausedChange={noop}
      onRetry={noop}
      onSaveMeta={noopAsync}
      onPickFile={noop}
      onAdjust={noop}
      onReset={noop}
    />,
  );
}

/** The <button>…</button> whose text contains `label`. */
function buttonWith(html: string, label: string): string {
  const parts = html.split('<button').slice(1).map((b) => `<button${b.slice(0, b.indexOf('</button>'))}`);
  const hit = parts.find((b) => b.replace(/<[^>]+>/g, '').includes(label));
  if (!hit) throw new Error(`no button "${label}"`);
  return hit;
}

describe('/cast page', () => {
  it('loading: skeletons, the preview hero with the cartoon duo, the privacy notice and tips', () => {
    setTestTheme('christmas');
    const html = pageView({ status: 'loading' });
    expect(html).toContain('Christmas cast');
    expect(html).toContain('Loading your cast…');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain(CAST_PRIVACY_LINE);
    expect(html).toContain('These photos are shown to everyone who joins your games.');
    expect(html).toMatch(/front-facing photo/i);
    expect(html).toMatch(/plain background works best/i);
    expect(html).toContain('Lobby · on the big screen');
    expect(html).toContain('Join screen · on players’ phones');
    expect(html).toContain('href="/dashboard"');
  });

  it('ready: one card per character with their state, buttons enabled only when they can act', () => {
    setTestTheme('christmas');
    const html = pageView({ status: 'ready', data: [photoMember, defaultMember] });
    expect(html.match(/data-cast-card="/g)).toHaveLength(2);
    expect(html).toContain('Character 1');
    expect(html).toContain('Character 2');
    expect(html).toContain('Santa Sam');
    expect(html).toContain('Photo face');
    expect(html).toContain('Cartoon face');
    // Character 1 (photo): Adjust + Reset enabled; Character 2 (cartoon): both disabled.
    const [card1, card2] = html.split('data-cast-card="').slice(1);
    expect(buttonWith(card1, 'Adjust')).not.toContain(' disabled=""');
    expect(buttonWith(card1, 'Reset to cartoon')).not.toContain(' disabled=""');
    expect(buttonWith(card2, 'Adjust')).toContain(' disabled=""');
    expect(buttonWith(card2, 'Reset to cartoon')).toContain(' disabled=""');
    expect(card2).toContain('Upload a photo first');
    // Upload is a real file input (any image the browser can open).
    expect(card1).toMatch(/<input type="file" accept="image\/\*"/);
    expect(card1).toContain('Upload new photo');
    expect(card2).toContain('Upload photo');
    // Costume radios reflect the saved costume; name field is limited to CAST_NAME_MAX.
    const radio = (html: string, value: string) => html.match(new RegExp('<input type="radio"[^>]*value="' + value + '"[^>]*>'))?.[0] ?? '';
    expect(radio(card1, 'santa')).toContain('checked=""');
    expect(radio(card1, 'elf')).not.toContain('checked=""');
    expect(radio(card2, 'elf')).toContain('checked=""');
    expect(radio(card2, 'santa')).not.toContain('checked=""');
    expect(card1).toContain('maxLength="24"');
    expect(card1).toContain('value="Santa Sam"');
  });

  it('error: a retryable error state', () => {
    const html = pageView({ status: 'error', message: 'Network error — check your connection' });
    expect(html).toContain('Couldn’t load your cast');
    expect(html).toContain('Network error — check your connection');
    expect(html).toContain('Try again');
  });

  it('Christmas adds snow and lights to the hero; Classic explains when the cast appears', () => {
    setTestTheme('christmas');
    const xmas = pageView({ status: 'loading' }, true);
    expect(xmas).toContain('festive-');
    expect(xmas).not.toContain('Other games keep the classic look');
    setTestTheme('classic');
    const classic = pageView({ status: 'loading' }, false);
    expect(classic).not.toContain('festive-');
    expect(classic).toContain('Your cast appears in games that use the Christmas theme');
  });

  it('the routed page renders inside the app shell (loading first)', () => {
    setTestTheme('christmas');
    const html = render(
      <AuthProvider>
        <ToastProvider>
          <CastPage />
        </ToastProvider>
      </AuthProvider>,
    );
    expect(html).toContain('id="main"');
    expect(html).toContain('Loading your cast…');
  });

  it('a card on its own: preview, name tag and costume choice', () => {
    setTestTheme('christmas');
    const html = render(<CastCard member={photoMember} onSaveMeta={noopAsync} onPickFile={noop} onAdjust={noop} onReset={noop} animatedDefault={false} />);
    expect(html).toContain('data-cast-card-preview');
    expect(html).toContain('Name tag');
    // The name really is shown: on the lobby sleigh's name plate.
    expect(html).toContain('Painted on a little name plate on the lobby sleigh, under this character.');
    expect(html).toContain('Costume');
    expect(html).toContain('Santa');
    expect(html).toContain('Elf');
    expect(html).toContain('Animate preview');
    expect(html).toMatch(/role="switch" aria-checked="false"/);
  });
});

// ---------------------------------------------------------------------------
// Editor body states
// ---------------------------------------------------------------------------

function body(over: Partial<CastEditorBodyProps> = {}): string {
  const props: CastEditorBodyProps = {
    member: { slot: 1, name: 'Santa Sam', costume: 'santa', headUrl: null },
    other: { slot: 2, name: '', costume: 'elf', headUrl: null },
    status: { kind: 'ready' },
    photo: null,
    sourceCanvas: null,
    crop: photoMember.crop,
    shape: 'hair',
    removeBackground: true,
    thumbs: null,
    saving: null,
    saveError: null,
    dirty: true,
    animated: false,
    onAnimatedChange: noop,
    onAction: noop,
    onRemoveBackgroundChange: noop,
    onAutoFit: noop,
    onReset: noop,
    onRetry: noop,
    onPickFile: noop,
    ...over,
  };
  return render(<CastEditorBody {...props} />);
}

describe('editor dialog body', () => {
  const upload = processPhoto(portrait());
  const saved = savedPhoto(upload.cutout!, true);

  it('loading: a spoken status over the stage; the controls are disabled', () => {
    const html = body({ status: { kind: 'loading', message: 'Cutting out the background…' } });
    expect(html).toContain('data-cast-editor="loading"');
    expect(html).toMatch(/role="status"[^>]*>.*Cutting out the background…/s);
    expect(html).toMatch(/<fieldset disabled=""/);
  });

  it('error: an alert with "Choose another photo" and "Try again"', () => {
    const html = body({ status: { kind: 'error', message: 'We couldn’t open that photo.' } });
    expect(html).toMatch(/role="alert"/);
    expect(html).toContain('We couldn’t open that photo.');
    expect(html).toContain('Choose another photo');
    expect(html).toContain('Try again');
  });

  it('ready (new photo): stage with the hat-brim and chin guides, precise controls, preview, background before/after', () => {
    const html = body({ photo: upload, thumbs: { before: 'data:image/png;base64,AAA', after: 'data:image/png;base64,BBB' } });
    expect(html).toContain('data-cast-editor="ready"');
    // Stage: focusable, labelled, described by the usage hint; guides drawn.
    expect(html).toMatch(/data-cast-stage=""/);
    expect(html).toMatch(/tabindex="0"/);
    expect(html).toContain('aria-roledescription="photo positioner"');
    // role=application hands the arrow / + / − / [ ] keys to the stage in screen readers' browse mode;
    // the keys are explained by the description (no ambiguous aria-keyshortcuts).
    expect(html).toContain('role="application"');
    expect(html).not.toContain('aria-keyshortcuts');
    expect(html).toContain('data-cast-guides="hair"');
    expect(html).toContain('Hairline here');
    expect(html).toContain('Chin here');
    expect(html).toMatch(/touch-none/);
    expect(html).toMatch(/hold Shift for\s+bigger steps/);
    // Precise controls.
    expect(html).toContain('Zoom');
    expect(html).toContain('aria-valuetext="194%"');
    expect(html).toContain('Straighten');
    expect(html).toContain('aria-valuetext="Straight"');
    for (const label of ['Move photo up', 'Move photo down', 'Move photo left', 'Move photo right', 'Zoom in', 'Zoom out']) expect(html).toContain(`aria-label="${label}"`);
    expect(html).toContain('Auto-fit');
    expect(html).toContain('Reset');
    expect(html).not.toMatch(/<fieldset disabled=""/);
    // Preview on the character + mini sleigh.
    expect(html).toContain('data-cast-preview');
    expect(html).toContain('data-cast-sleigh-preview');
    expect(html).toContain('Lobby preview');
    // Background removal: switch on, before / after thumbnails, the one in use marked.
    expect(html).toContain('Remove plain background');
    expect(html).toContain('data-cast-background="removed"');
    expect(html).toContain('data:image/png;base64,AAA');
    expect(html).toContain('data:image/png;base64,BBB');
    expect(html).toMatch(/Background removed<span class="sr-only"> \(in use\)<\/span>/);
  });

  it("an empty head: a strong warning instead of the gentle hints (and no 'Looks good')", () => {
    const html = body({ photo: upload, hints: ['empty'] });
    expect(html).toContain('data-cast-hints="empty"');
    expect(html).toContain(FIT_HINT_TEXT.empty.replace(/’/g, '’'));
    expect(html).toContain('text-bad');
    expect(html).not.toContain('Looks good');
  });

  it('reduced motion: the previews stay still and a note replaces the Animate switch', () => {
    const still = body({ reducedMotion: true });
    expect(still).toContain(REDUCED_MOTION_NOTE);
    expect(still).not.toContain('role="switch"');
    const moving = body({ reducedMotion: false });
    expect(moving).not.toContain(REDUCED_MOTION_NOTE);
    expect(moving).toContain('role="switch"');
    setTestTheme('christmas');
    const card = render(<CastCard member={photoMember} onSaveMeta={noopAsync} onPickFile={noop} onAdjust={noop} onReset={noop} reducedMotion />);
    expect(card).toContain(REDUCED_MOTION_NOTE);
    expect(card).not.toContain('Animate preview');
    const page = render(
      <CastPageView
        cast={{ status: 'loading' }}
        christmas
        reducedMotion
        heroPaused={false}
        onHeroPausedChange={noop}
        onRetry={noop}
        onSaveMeta={noopAsync}
        onPickFile={noop}
        onAdjust={noop}
        onReset={noop}
      />,
    );
    expect(page).toContain(REDUCED_MOTION_NOTE);
    expect(page).not.toContain('Pause animation');
    expect(pageView({ status: 'loading' })).toContain('Pause animation');
  });

  it('placement hints show under the stage, or "Looks good"; nothing when there is no head to judge by', () => {
    const warn = body({ photo: upload, hints: ['chin', 'hair'] });
    expect(warn).toContain('data-cast-hints="chin hair"');
    expect(warn).toContain('the fur collar would hide it');
    expect(warn).toContain('Some hair is outside the bright area');
    expect(warn).not.toContain('Or switch on');
    const oval = body({ photo: upload, hints: ['hair'], shape: 'face', removeBackground: false });
    expect(oval).toContain('Or switch on “Remove plain background” to keep it.');
    const ok = body({ photo: upload, hints: [] });
    expect(ok).toContain('data-cast-hints="ok"');
    expect(ok).toContain('Looks good: hairline on the hat brim, chin on the chin line.');
    const unknown = body({ photo: upload, hints: null });
    expect(unknown).not.toContain('data-cast-hints=');
    expect(unknown).not.toContain('Looks good');
  });

  it('ready (new photo, background kept): the tighter face guide and the switch off', () => {
    const html = body({ photo: { ...upload, confident: false }, removeBackground: false, shape: 'face' });
    expect(html).toContain('data-cast-guides="face"');
    expect(html).toContain('data-cast-background="kept"');
    expect(html).toMatch(/doesn’t look plain/);
  });

  it('ready (saved photo): no background switch, a note instead; "No changes yet" until moved', () => {
    const html = body({ photo: saved, dirty: false });
    expect(html).not.toContain('Remove plain background');
    expect(html).toContain('background of this photo was removed when it was uploaded');
    expect(html).toContain('No changes yet');
  });

  it('saving: a progress bar with the percentage; save errors are alerts', () => {
    const html = body({ photo: upload, saving: { progress: 0.42, label: 'Uploading…' } });
    expect(html).toMatch(/role="progressbar"[^>]*aria-valuenow="42"/);
    expect(html).toContain('Uploading…');
    expect(html).toMatch(/<fieldset disabled=""/);
    const err = body({ photo: upload, saveError: 'This photo is too large to upload. Try a smaller one.' });
    expect(err).toMatch(/role="alert"[^>]*>.*too large to upload/s);
  });
});

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

function hostView(extra: Partial<HostView> = {}): HostView {
  return {
    role: 'host',
    theme: 'christmas',
    cast: [...DEFAULT_CAST],
    sessionId: 's1',
    pin: '482913',
    joinUrl: 'http://rally.test/join/482913',
    quizTitle: 'Quiz',
    phase: 'LOBBY',
    pausedFrom: null,
    questionIndex: -1,
    totalQuestions: 5,
    question: null,
    countdownEndsAt: null,
    deadline: null,
    pausedRemainingMs: null,
    answeredCount: 0,
    playerCount: 2,
    reveal: null,
    leaderboard: null,
    podium: null,
    joinLocked: false,
    roster: [],
    standings: null,
    ...extra,
  } as HostView;
}

function bar(view: HostView): string {
  return render(
    <HostControlBar
      view={view}
      status="online"
      primary={hostPrimaryAction(view)}
      pending={null}
      onAction={noop}
      onPrimary={noop}
      onRequestEndGame={noop}
      onRequestFinishEarly={noop}
      onToggleLock={noop}
      lockPending={false}
      onOpenRoster={noop}
      onCopyJoinLink={noop}
      collapsed={false}
      onCollapsedChange={noop}
      fullscreen={{ supported: false, active: false, toggle: noop }}
    />,
  );
}

describe('entry points', () => {
  it('presenter bar: "Edit cast" opens /cast in a new tab — Christmas lobby only', () => {
    setTestTheme('christmas');
    const lobby = bar(hostView());
    expect(lobby).toMatch(/<a href="\/cast"[^>]*target="_blank" rel="noopener"[^>]*>(?:(?!<\/a>).)*Edit cast<span class="sr-only"> \(opens in a new tab\)<\/span><\/a>/s);
    expect(bar(hostView({ phase: 'LEADERBOARD', questionIndex: 1 }))).not.toContain('Edit cast');
    setTestTheme('classic');
    expect(bar(hostView({ theme: 'classic' }))).not.toContain('Edit cast');
  });

  it('dashboard: a "Christmas cast" button links to /cast', () => {
    setTestTheme('christmas');
    const html = render(
      <AuthProvider>
        <ToastProvider>
          <DashboardPage />
        </ToastProvider>
      </AuthProvider>,
    );
    expect(html).toMatch(/<a[^>]*href="\/cast"[^>]*>.*Christmas cast<\/a>/s);
  });

  it('the /cast route is signed-in only and lazy-loaded', () => {
    const main = readFileSync(fileURLToPath(new URL('../../client/src/main.tsx', import.meta.url)), 'utf8');
    expect(main).toContain("const CastPage = lazy(() => import('./pages/cast/CastPage.tsx'));");
    expect(main).toContain("{ path: '/cast', element: authed(<CastPage />) },");
  });
});
