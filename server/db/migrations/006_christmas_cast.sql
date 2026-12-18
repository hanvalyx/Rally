-- 006: "Christmas cast" — two photo-faced chibi Santa characters per host account (shared/cast.ts).
-- Purely additive: a new table; nothing existing is touched.
-- source_key / head_key are media-storage keys (files served at /media/<key>); NULL = no photo yet
-- (the character shows a default cartoon face). crop is the JSON CastCrop used to re-edit.
CREATE TABLE cast_members (
  user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slot               INTEGER NOT NULL CHECK (slot IN (1, 2)),
  name               TEXT NOT NULL DEFAULT '',
  costume            TEXT NOT NULL DEFAULT 'santa' CHECK (costume IN ('santa', 'elf')),
  source_key         TEXT,
  head_key           TEXT,
  crop               TEXT,
  remove_background  INTEGER NOT NULL DEFAULT 1,
  updated_at         INTEGER NOT NULL,
  PRIMARY KEY (user_id, slot)
);
