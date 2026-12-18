/**
 * Image upload + serving — docs/ARCHITECTURE.md §4 (uploads) and §5 (Media).
 *
 * Upload pipeline: auth + 'edit' capability + per-user rate limit + "storage not already full" are
 * checked BEFORE the body is read; multer buffers at most config.maxUploadBytes (413 beyond); the
 * type is detected from magic bytes only (client MIME/filename ignored; SVG and everything else
 * rejected); width/height are parsed from the image header; the file must fit the uploader's
 * storage quota (413 quota_exceeded, ./quota.ts) and is stored under a fresh random key.
 */
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import type { AppContext } from '../context.ts';
import { run } from '../db/db.ts';
import { currentUser } from '../auth/session.ts';
import { badRequest, HttpError, notFound, tooMany } from '../lib/http.ts';
import { createRateLimiter } from '../lib/rateLimit.ts';
import { requireQuizCapability } from '../quizzes/permissions.ts';
import { MAX_IMAGE_DIMENSION, MEDIA_KEY_RE, mediaUrl } from '../../shared/constants.ts';
import type { MediaUploadResult } from '../../shared/types.ts';
import { detectImageFormat, extOfKey, MIME_BY_EXT, newMediaKey, readImageDimensions } from './image.ts';
import { assertMediaQuota, withMediaQuota } from './quota.ts';

/** Mounted at /api/quizzes — POST /:id/media (multipart field `file`). */
export function mediaUploadRouter(ctx: AppContext): Router {
  const router = Router();
  const uploadLimiter = createRateLimiter({ windowMs: 10 * 60_000, max: 60 });
  const parseUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: ctx.config.maxUploadBytes, files: 1, fields: 5, parts: 8 },
  }).single('file');

  /** Cheap checks first so unauthenticated / unauthorised uploads are never buffered. */
  const authorize = (req: Request<{ id: string }>, _res: Response, next: NextFunction) => {
    const user = currentUser(req);
    requireQuizCapability(ctx.db, user.id, req.params.id, 'edit');
    if (!uploadLimiter.hit(`media:${user.id}`)) throw tooMany('Too many uploads, try again in a few minutes');
    assertMediaQuota(ctx, user.id, 1); // storage already full: refuse before buffering anything
    next();
  };

  router.post('/:id/media', authorize, parseUpload, async (req: Request<{ id: string }>, res: Response) => {
    const user = currentUser(req);
    const quizId = req.params.id;
    const file = req.file;
    if (!file || !file.buffer?.length) throw badRequest('Choose an image to upload');

    const buf = file.buffer;
    const format = detectImageFormat(buf);
    if (!format) throw new HttpError(400, 'unsupported_type', 'Only PNG, JPEG, GIF or WebP images are supported');
    const dims = readImageDimensions(buf, format.ext);
    if (!dims) throw new HttpError(400, 'invalid_image', 'This image file appears to be damaged');
    const { width, height } = dims;
    if (width < 1 || height < 1 || width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
      throw new HttpError(400, 'invalid_dimensions', `Images must be between 1 and ${MAX_IMAGE_DIMENSION} pixels on each side`, {
        width,
        height,
      });
    }

    const key = newMediaKey(format.ext);
    await withMediaQuota(ctx, user.id, buf.length, async () => {
      await ctx.storage.put(key, buf);
      try {
        run(
          ctx.db,
          `INSERT INTO media (key, quiz_id, uploader_id, mime, size_bytes, width, height, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          key,
          quizId,
          user.id,
          format.mime,
          buf.length,
          width,
          height,
          Date.now(),
        );
      } catch (err) {
        await ctx.storage.delete(key).catch(() => undefined);
        throw err;
      }
    });

    const result: MediaUploadResult = { key, url: mediaUrl(key)!, mime: format.mime, sizeBytes: buf.length, width, height };
    res.status(201).json(result);
  });

  return router;
}

/** Storage-key prefix for Christmas-cast face images (fits MEDIA_KEY_RE; see server/cast/routes.ts). */
export const CAST_KEY_PREFIX = 'cast-';

/** Mounted at /media — GET /:key (public; keys are unguessable). */
export function mediaServeRouter(ctx: AppContext): Router {
  const router = Router();

  router.get('/:key', (req, res, next) => {
    const key = req.params.key;
    const ext = MEDIA_KEY_RE.test(key) ? extOfKey(key) : null;
    const filePath = ext ? ctx.storage.resolve(key) : null;
    if (!ext || !filePath) throw notFound('Image not found');

    // The extension was derived from the file's magic bytes at upload time, so it is trustworthy.
    res.setHeader('Content-Type', MIME_BY_EXT[ext]);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    // Quiz images never change under a key → cache "forever". Christmas-cast faces are people's photos
    // the host may replace or reset at any time: keep them out of shared caches and expire them quickly
    // so a removed face does not linger on players' phones.
    res.setHeader('Cache-Control', key.startsWith(CAST_KEY_PREFIX) ? 'private, max-age=600' : 'public, max-age=31536000, immutable');
    res.sendFile(filePath, { cacheControl: false, dotfiles: 'deny' }, (err) => {
      if (err && !res.headersSent) next(notFound('Image not found'));
    });
  });

  return router;
}
