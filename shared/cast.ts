/**
 * "Christmas cast": two chibi Santa characters whose faces come from photos the host uploads
 * (Christmas theme only). Each host account has its own cast (two slots). Shown on the participant
 * join screen (once the game PIN is known) and in the host lobby (projector), animated.
 *
 * Images (both stored in the server's media storage, served at /media/<key>):
 *  - source: the uploaded photo after optional plain-background removal, downscaled — kept only so the
 *    host can re-adjust the crop later (never shown to players).
 *  - head:   the final cut-out head the animation shows: a square transparent PNG rendered by the editor
 *    from source + crop, following HEAD_IMAGE geometry below.
 *
 * HEAD_IMAGE geometry (fractions of the square head image) — the editor shows these as guides and the
 * character artwork is drawn around them, so any saved head fits the costume:
 *  - hatLine:  where the Santa-hat brim sits (line up the hairline / top of the forehead here)
 *  - chinLine: where the chin should end (the fur collar overlaps just below it)
 *  - faceWidth: typical face width; centerX: the face's vertical axis
 */
export const CAST_SLOTS = [1, 2] as const;
export type CastSlot = (typeof CAST_SLOTS)[number];

export const COSTUMES = ['santa', 'elf'] as const;
export type CastCostume = (typeof COSTUMES)[number];

export const HEAD_IMAGE = {
  /** Pixel size of the saved head PNG (square). */
  size: 512,
  hatLine: 0.3,
  chinLine: 0.9,
  faceWidth: 0.6,
  centerX: 0.5,
} as const;

/** How the source photo is placed into the head square (editor-only semantics; stored to re-edit). */
export interface CastCrop {
  /** Scale of the source photo relative to "photo height fills the head square". */
  zoom: number;
  /** Offset of the photo centre from the head-square centre, in head-image pixels (HEAD_IMAGE.size scale). */
  x: number;
  y: number;
  /** Rotation in degrees (to straighten a tilted head). */
  rotation: number;
}

export const CAST_CROP_LIMITS = {
  zoom: { min: 0.2, max: 6 },
  offset: { min: -1536, max: 1536 },
  rotation: { min: -45, max: 45 },
} as const;

export const DEFAULT_CAST_CROP: CastCrop = { zoom: 1, x: 0, y: 0, rotation: 0 };

/** What players / the projector receive. headUrl null = a cute default cartoon face. */
export interface CastMemberView {
  slot: CastSlot;
  /** Optional display name (e.g. shown in a little name tag). */
  name: string;
  costume: CastCostume;
  headUrl: string | null;
}

/** What the host's own editor receives (GET /api/cast). */
export interface CastMemberEditable extends CastMemberView {
  sourceUrl: string | null;
  crop: CastCrop;
  removeBackground: boolean;
  updatedAt: number | null;
}

export const DEFAULT_CAST: readonly CastMemberView[] = [
  { slot: 1, name: '', costume: 'santa', headUrl: null },
  { slot: 2, name: '', costume: 'elf', headUrl: null },
];

export const CAST_NAME_MAX = 24;
