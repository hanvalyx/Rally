/**
 * Per-account image storage quota (config.mediaQuotaBytes; 0 = unlimited).
 * Uploaded files and the copies made when duplicating a quiz both count against the account that
 * created them (media.uploader_id). Stored files are never garbage-collected, so this quota (not
 * the upload rate limit) is what bounds disk use.
 *
 * Bytes being written right now are reserved in memory, so parallel requests cannot all pass the
 * check before any of them has recorded its media rows.
 */
import type { AppContext } from '../context.ts';
import type { DB } from '../db/db.ts';
import { one } from '../db/db.ts';
import { HttpError } from '../lib/http.ts';

type QuotaContext = Pick<AppContext, 'db' | 'config'>;

/** db -> userId -> bytes reserved by writes in progress */
const inFlight = new WeakMap<DB, Map<string, number>>();

function pendingFor(db: DB): Map<string, number> {
  let pending = inFlight.get(db);
  if (!pending) inFlight.set(db, (pending = new Map()));
  return pending;
}

export function storedMediaBytes(db: DB, userId: string): number {
  return one<{ total: number }>(db, 'SELECT COALESCE(SUM(size_bytes), 0) AS total FROM media WHERE uploader_id = ?', userId)?.total ?? 0;
}

function formatBytes(n: number): string {
  return n >= 1024 * 1024 ? `${+(n / (1024 * 1024)).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`;
}

/** Throws 413 quota_exceeded when storing `bytes` more would take the user over their quota. */
export function assertMediaQuota(ctx: QuotaContext, userId: string, bytes: number): void {
  const quota = ctx.config.mediaQuotaBytes;
  if (quota <= 0 || bytes <= 0) return;
  const used = storedMediaBytes(ctx.db, userId) + (pendingFor(ctx.db).get(userId) ?? 0);
  if (used + bytes > quota) {
    throw new HttpError(413, 'quota_exceeded', `Not enough image storage left on your account (limit ${formatBytes(quota)})`, {
      quotaBytes: quota,
      usedBytes: used,
    });
  }
}

/**
 * Check the quota, then reserve `bytes` while `write` runs. `write` must insert the media rows
 * before it resolves, so the bytes are accounted for in the database once the reservation ends.
 */
export async function withMediaQuota<T>(ctx: QuotaContext, userId: string, bytes: number, write: () => Promise<T>): Promise<T> {
  assertMediaQuota(ctx, userId, bytes);
  const pending = pendingFor(ctx.db);
  pending.set(userId, (pending.get(userId) ?? 0) + bytes);
  try {
    return await write();
  } finally {
    const left = (pending.get(userId) ?? 0) - bytes;
    if (left > 0) pending.set(userId, left);
    else pending.delete(userId);
  }
}
