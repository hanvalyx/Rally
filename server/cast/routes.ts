/**
 * Christmas cast API — docs/ARCHITECTURE.md §5 "Christmas cast". Mounted at /api/cast, signed in.
 * Each host account has its own two-slot cast (shared/cast.ts); a user can only ever read or change
 * their OWN cast (no path takes a user id). Players and the projector see only CastMemberView
 * (name, costume, headUrl) through JoinLookup.cast / StageView.cast.
 *
 *   GET    /        → { cast: CastMemberEditable[] }   both slots, defaults where nothing is saved
 *   PUT    /:slot   multipart, every part optional (but not all missing):
 *                     source — the processed photo (PNG / JPEG / WebP by magic bytes, ≤ maxUploadBytes,
 *                              ≤ 6000 px a side), kept so the crop can be re-edited
 *                     head   — the rendered head (PNG, square, 256–1024 px); REQUIRED whenever `source`
 *                              is sent or `meta.crop` differs from the stored crop
 *                     meta   — text field, JSON { name?, costume?, crop?, removeBackground? }, merged over
 *                              the stored slot (a meta-only update needs no files; it may also be sent
 *                              as a plain JSON body of the same shape)
 *                   → { member: CastMemberEditable }
 *   DELETE /:slot   → { member } (the slot's defaults); its files are deleted
 *
 * Writes: rate-limited per user and checked (auth, slot) BEFORE the body is buffered; new files are
 * stored under fresh random keys, the row is read + upserted in one synchronous transaction, and
 * only then are the replaced files deleted (on a failed write the new files are removed instead).
 * Every successful write tells the GameManager, which pushes the new cast to that host's open games.
 */
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { tx } from '../db/db.ts';
import { currentUser } from '../auth/session.ts';
import { HttpError, notFound, tooMany } from '../lib/http.ts';
import { logger } from '../lib/log.ts';
import { createRateLimiter } from '../lib/rateLimit.ts';
import { detectImageFormat, newMediaKey, readImageDimensions, type ImageExt } from '../media/image.ts';
import { CAST_KEY_PREFIX } from '../media/routes.ts';
import { MAX_IMAGE_DIMENSION } from '../../shared/constants.ts';
import { CAST_CROP_LIMITS, CAST_NAME_MAX, COSTUMES, type CastMemberEditable } from '../../shared/cast.ts';
import { cleanLine, formatZodError } from '../../shared/validation.ts';
import {
  defaultCastRecord,
  deleteCastRecord,
  getCastRecord,
  loadCastRecords,
  parseSlot,
  sameCrop,
  saveCastRecord,
  toCastEditable,
  type CastRecord,
} from './repo.ts';

/** PUT + DELETE per user. */
export const CAST_WRITE_LIMIT = { windowMs: 10 * 60_000, max: 30 };
/** Accepted pixel size of the rendered head PNG (it is square; HEAD_IMAGE.size = 512 is the norm). */
export const CAST_HEAD_PX = { min: 256, max: 1024 } as const;
const SOURCE_FORMATS: readonly ImageExt[] = ['png', 'jpg', 'webp'];

const range = (lim: { min: number; max: number }) => z.number().min(lim.min).max(lim.max);

export const castCropSchema = z.object({
  zoom: range(CAST_CROP_LIMITS.zoom),
  x: range(CAST_CROP_LIMITS.offset),
  y: range(CAST_CROP_LIMITS.offset),
  rotation: range(CAST_CROP_LIMITS.rotation),
});

/** PUT meta: every field optional, merged over the stored slot. Names are cleaned like nicknames. */
export const castMetaSchema = z.object({
  name: z
    .string()
    .transform(cleanLine)
    .pipe(z.string().max(CAST_NAME_MAX, `Names can be at most ${CAST_NAME_MAX} characters`))
    .optional(),
  costume: z.enum(COSTUMES).optional(),
  crop: castCropSchema.optional(),
  removeBackground: z.boolean().optional(),
});
export type CastMeta = z.output<typeof castMetaSchema>;

const invalidMeta = (message: string, details?: unknown) => new HttpError(400, 'invalid_meta', message, details);
const headRequired = () =>
  new HttpError(400, 'head_required', 'Send the rendered head image (field "head") together with a new photo or crop');

/** The `meta` part (multipart) or the JSON body; null when the request carries none. */
function readMeta(req: Request): CastMeta | null {
  let raw: unknown;
  if (req.is('multipart/form-data')) {
    const field = (req.body as Record<string, unknown> | undefined)?.meta;
    if (field === undefined) return null;
    if (typeof field !== 'string') throw invalidMeta('Send "meta" once, as a JSON text field');
    try {
      raw = JSON.parse(field);
    } catch {
      throw invalidMeta('"meta" must be valid JSON');
    }
  } else if (req.is('application/json')) {
    raw = req.body;
  } else {
    return null;
  }
  const parsed = castMetaSchema.safeParse(raw);
  if (!parsed.success) throw invalidMeta('Some character settings are invalid', formatZodError(parsed.error));
  return parsed.data;
}

/** The uploaded photo: PNG / JPEG / WebP by magic bytes (client MIME ignored), sane dimensions. */
function checkSource(buf: Buffer): ImageExt {
  const format = detectImageFormat(buf);
  if (!format || !SOURCE_FORMATS.includes(format.ext)) {
    throw new HttpError(400, 'unsupported_type', 'Only PNG, JPEG or WebP photos are supported');
  }
  const dims = readImageDimensions(buf, format.ext);
  if (!dims) throw new HttpError(400, 'invalid_image', 'This photo appears to be damaged');
  const { width, height } = dims;
  if (width < 1 || height < 1 || width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
    throw new HttpError(400, 'invalid_dimensions', `Photos must be between 1 and ${MAX_IMAGE_DIMENSION} pixels on each side`, {
      width,
      height,
    });
  }
  return format.ext;
}

/** The rendered head: a square PNG of CAST_HEAD_PX pixels (transparency needs PNG). */
function checkHead(buf: Buffer): void {
  if (detectImageFormat(buf)?.ext !== 'png') throw new HttpError(400, 'head_not_png', 'The character head must be a PNG image');
  const dims = readImageDimensions(buf, 'png');
  if (!dims) throw new HttpError(400, 'invalid_image', 'The character head image appears to be damaged');
  const { width, height } = dims;
  if (width !== height) throw new HttpError(400, 'head_not_square', 'The character head must be a square image', { width, height });
  if (width < CAST_HEAD_PX.min || width > CAST_HEAD_PX.max) {
    throw new HttpError(400, 'head_wrong_size', `The character head must be ${CAST_HEAD_PX.min}–${CAST_HEAD_PX.max} pixels wide`, {
      width,
      height,
    });
  }
}

/** Mounted at /api/cast */
export function castRouter(ctx: AppContext): Router {
  const router = Router();
  const { db } = ctx;
  const writeLimiter = createRateLimiter(CAST_WRITE_LIMIT);
  const parseUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: ctx.config.maxUploadBytes, files: 2, fields: 3, fieldSize: 8 * 1024, parts: 6 },
  }).fields([
    { name: 'source', maxCount: 1 },
    { name: 'head', maxCount: 1 },
  ]);

  /** Cheap checks first, so signed-out, bad-slot and over-limit writes are never buffered. */
  const authorizeWrite = (req: Request<{ slot: string }>, _res: Response, next: NextFunction) => {
    const user = currentUser(req);
    if (!parseSlot(req.params.slot)) throw notFound('Unknown character slot');
    if (!writeLimiter.hit(`cast:${user.id}`)) throw tooMany('Too many character changes — try again in a few minutes');
    next();
  };

  /** Best effort: a file that cannot be deleted is only wasted disk, never a broken character. */
  async function deleteFiles(keys: (string | null)[]): Promise<void> {
    for (const key of keys) {
      if (!key) continue;
      await ctx.storage.delete(key).catch((err: unknown) => logger.warn('cast_file_delete_failed', { key, err: String(err) }));
    }
  }

  router.get('/', (req, res) => {
    const user = currentUser(req);
    const cast: CastMemberEditable[] = loadCastRecords(db, user.id).map(toCastEditable);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ cast });
  });

  router.put('/:slot', authorizeWrite, parseUpload, async (req: Request<{ slot: string }>, res: Response) => {
    const user = currentUser(req);
    const slot = parseSlot(req.params.slot)!;
    const meta = readMeta(req);
    const files = (req.files ?? {}) as Record<string, Express.Multer.File[] | undefined>;
    const source = files.source?.[0];
    const head = files.head?.[0];
    if (!source && !head && (!meta || Object.keys(meta).length === 0)) {
      throw new HttpError(400, 'empty_update', 'Nothing to save: send a photo, a head image or settings');
    }

    const sourceExt = source ? checkSource(source.buffer) : null;
    if (head) checkHead(head.buffer);
    if (!head) {
      if (source) throw headRequired();
      if (meta?.crop && !sameCrop(meta.crop, getCastRecord(db, user.id, slot).crop)) throw headRequired();
    }

    const written: string[] = [];
    const store = async (buf: Buffer, ext: ImageExt): Promise<string> => {
      // The CAST_KEY_PREFIX tells /media to cache people's faces only briefly (see server/media/routes.ts).
      const key = CAST_KEY_PREFIX + newMediaKey(ext);
      await ctx.storage.put(key, buf);
      written.push(key);
      return key;
    };
    let saved: CastRecord;
    let replaced: (string | null)[];
    try {
      const sourceKey = source ? await store(source.buffer, sourceExt!) : null;
      const headKey = head ? await store(head.buffer, 'png') : null;
      // Read + write in one synchronous step: concurrent saves of the same slot each replace (and
      // later delete) exactly the files the other left behind, so no file is orphaned or lost.
      ({ saved, replaced } = tx(db, () => {
        const prev = getCastRecord(db, user.id, slot);
        const next: CastRecord & { updatedAt: number } = {
          slot,
          name: meta?.name ?? prev.name,
          costume: meta?.costume ?? prev.costume,
          crop: meta?.crop ?? prev.crop,
          removeBackground: meta?.removeBackground ?? prev.removeBackground,
          sourceKey: sourceKey ?? prev.sourceKey,
          headKey: headKey ?? prev.headKey,
          updatedAt: Date.now(),
        };
        saveCastRecord(db, user.id, next);
        const kept = new Set([next.sourceKey, next.headKey]);
        return { saved: next, replaced: [prev.sourceKey, prev.headKey].filter((k) => !kept.has(k)) };
      }));
    } catch (err) {
      await deleteFiles(written);
      throw err;
    }
    logger.info('cast_saved', { userId: user.id, slot, photo: !!source, head: !!head });
    // Open games switch to the new head first, then the replaced files go.
    ctx.games.castChanged(user.id);
    await deleteFiles(replaced);
    res.json({ member: toCastEditable(saved) });
  });

  router.delete('/:slot', authorizeWrite, async (req: Request<{ slot: string }>, res: Response) => {
    const user = currentUser(req);
    const slot = parseSlot(req.params.slot)!;
    const prev = tx(db, () => {
      const p = getCastRecord(db, user.id, slot);
      deleteCastRecord(db, user.id, slot);
      return p;
    });
    if (prev.updatedAt !== null) logger.info('cast_reset', { userId: user.id, slot });
    ctx.games.castChanged(user.id);
    await deleteFiles([prev.sourceKey, prev.headKey]);
    res.json({ member: toCastEditable(defaultCastRecord(slot)) });
  });

  return router;
}
