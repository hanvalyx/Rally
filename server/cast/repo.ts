/**
 * Christmas cast storage — table `cast_members` (migration 006), contract in shared/cast.ts.
 *
 * One row per (host account, slot). A slot without a row is that slot's default (DEFAULT_CAST: no
 * photo → the client draws a cartoon face). Rows hold media-storage KEYS; they become URLs
 * (/media/<key>) only when converted to a view:
 *  - CastMemberView (players / projector): slot, name, costume, headUrl — nothing else.
 *  - CastMemberEditable (the owner's own editor, GET /api/cast): + sourceUrl, crop, removeBackground.
 */
import type { DB } from '../db/db.ts';
import { all, run } from '../db/db.ts';
import { mediaUrl } from '../../shared/constants.ts';
import {
  CAST_CROP_LIMITS,
  CAST_SLOTS,
  COSTUMES,
  DEFAULT_CAST,
  DEFAULT_CAST_CROP,
  type CastCostume,
  type CastCrop,
  type CastMemberEditable,
  type CastMemberView,
  type CastSlot,
} from '../../shared/cast.ts';

interface CastRow {
  slot: number;
  name: string;
  costume: string;
  source_key: string | null;
  head_key: string | null;
  crop: string | null;
  remove_background: number;
  updated_at: number;
}

/** One slot's stored state in server terms (storage keys, not URLs). */
export interface CastRecord {
  slot: CastSlot;
  name: string;
  costume: CastCostume;
  sourceKey: string | null;
  headKey: string | null;
  crop: CastCrop;
  removeBackground: boolean;
  /** null = never saved (defaults). */
  updatedAt: number | null;
}

/** ':slot' route param → slot, or null for anything but "1" / "2". */
export function parseSlot(raw: unknown): CastSlot | null {
  return raw === '1' ? 1 : raw === '2' ? 2 : null;
}

export function defaultCastRecord(slot: CastSlot): CastRecord {
  const base = DEFAULT_CAST.find((m) => m.slot === slot)!;
  return {
    slot,
    name: base.name,
    costume: base.costume,
    sourceKey: null,
    headKey: null,
    crop: { ...DEFAULT_CAST_CROP },
    removeBackground: true,
    updatedAt: null,
  };
}

const clamp = (n: number, lim: { min: number; max: number }) => Math.min(lim.max, Math.max(lim.min, n));

/** Stored crop JSON → CastCrop; anything unreadable falls back to the default crop (never throws). */
function parseCrop(json: string | null): CastCrop {
  if (!json) return { ...DEFAULT_CAST_CROP };
  try {
    const c = JSON.parse(json) as Partial<Record<keyof CastCrop, unknown>>;
    const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
    return {
      zoom: clamp(num(c.zoom, DEFAULT_CAST_CROP.zoom), CAST_CROP_LIMITS.zoom),
      x: clamp(num(c.x, DEFAULT_CAST_CROP.x), CAST_CROP_LIMITS.offset),
      y: clamp(num(c.y, DEFAULT_CAST_CROP.y), CAST_CROP_LIMITS.offset),
      rotation: clamp(num(c.rotation, DEFAULT_CAST_CROP.rotation), CAST_CROP_LIMITS.rotation),
    };
  } catch {
    return { ...DEFAULT_CAST_CROP };
  }
}

function rowToRecord(row: CastRow): CastRecord {
  const slot = row.slot as CastSlot;
  return {
    slot,
    name: row.name,
    costume: (COSTUMES as readonly string[]).includes(row.costume) ? (row.costume as CastCostume) : defaultCastRecord(slot).costume,
    sourceKey: row.source_key,
    headKey: row.head_key,
    crop: parseCrop(row.crop),
    removeBackground: row.remove_background === 1,
    updatedAt: row.updated_at,
  };
}

/** Both slots of `userId`'s cast, in slot order (defaults where nothing is stored). */
export function loadCastRecords(db: DB, userId: string): CastRecord[] {
  const rows = all<CastRow>(
    db,
    'SELECT slot, name, costume, source_key, head_key, crop, remove_background, updated_at FROM cast_members WHERE user_id = ?',
    userId,
  );
  return CAST_SLOTS.map((slot) => {
    const row = rows.find((r) => r.slot === slot);
    return row ? rowToRecord(row) : defaultCastRecord(slot);
  });
}

export function getCastRecord(db: DB, userId: string, slot: CastSlot): CastRecord {
  return loadCastRecords(db, userId).find((r) => r.slot === slot)!;
}

/** Insert or replace one slot. */
export function saveCastRecord(db: DB, userId: string, r: CastRecord & { updatedAt: number }): void {
  run(
    db,
    `INSERT INTO cast_members (user_id, slot, name, costume, source_key, head_key, crop, remove_background, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, slot) DO UPDATE SET
       name = excluded.name, costume = excluded.costume, source_key = excluded.source_key, head_key = excluded.head_key,
       crop = excluded.crop, remove_background = excluded.remove_background, updated_at = excluded.updated_at`,
    userId,
    r.slot,
    r.name,
    r.costume,
    r.sourceKey,
    r.headKey,
    JSON.stringify(r.crop),
    r.removeBackground ? 1 : 0,
    r.updatedAt,
  );
}

/** Remove one slot (back to defaults). */
export function deleteCastRecord(db: DB, userId: string, slot: CastSlot): void {
  run(db, 'DELETE FROM cast_members WHERE user_id = ? AND slot = ?', userId, slot);
}

/** What players and the projector may see — built field by field, so keys / crop never leak. */
export function toCastView(r: CastRecord): CastMemberView {
  return { slot: r.slot, name: r.name, costume: r.costume, headUrl: mediaUrl(r.headKey) };
}

export function toCastEditable(r: CastRecord): CastMemberEditable {
  return {
    ...toCastView(r),
    sourceUrl: mediaUrl(r.sourceKey),
    crop: { ...r.crop },
    removeBackground: r.removeBackground,
    updatedAt: r.updatedAt,
  };
}

/** The public cast of a host (StageView.cast / JoinLookup.cast): always both slots. */
export function loadCastViews(db: DB, userId: string): CastMemberView[] {
  return loadCastRecords(db, userId).map(toCastView);
}

export function sameCrop(a: CastCrop, b: CastCrop): boolean {
  return a.zoom === b.zoom && a.x === b.x && a.y === b.y && a.rotation === b.rotation;
}

export function sameCastViews(a: readonly CastMemberView[], b: readonly CastMemberView[]): boolean {
  return (
    a.length === b.length &&
    a.every((m, i) => m.slot === b[i].slot && m.name === b[i].name && m.costume === b[i].costume && m.headUrl === b[i].headUrl)
  );
}
