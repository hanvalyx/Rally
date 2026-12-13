-- The per-account image quota (server/media/quota.ts) sums size_bytes by uploader on every upload
-- and every quiz duplication. Covering index, so that is an index-only lookup, not a table scan.
-- IF NOT EXISTS keeps this safe to re-run should the file ever be renamed.
CREATE INDEX IF NOT EXISTS media_uploader ON media(uploader_id, size_bytes);
