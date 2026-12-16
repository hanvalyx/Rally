-- 005: per-question image display settings (enhancement 3) and multi-select partial credit (enhancement 1).
-- Additive and data-preserving: no existing quiz, question, image, session, answer or score is changed.

-- JSON ImageDisplay (shared/imageDisplay.ts). NULL = the original look, so every existing question
-- renders exactly as before until someone edits its image settings.
ALTER TABLE questions ADD COLUMN image_display TEXT;

-- Credit earned by the selection, 0-1 (1 = fully correct). NULL for answers recorded before this
-- migration (they were all-or-nothing: is_correct says which) and for polls.
ALTER TABLE answers ADD COLUMN accuracy REAL;

-- score_events.reason gains 'partial'. SQLite cannot alter a CHECK constraint in place, so the table is
-- rebuilt with identical columns and every existing row copied across (the migration runs in one
-- transaction: either all of this happens or none of it). No other table references score_events.
CREATE TABLE score_events_v5 (
  id              TEXT PRIMARY KEY,
  session_id      TEXT NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  player_id       TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  question_index  INTEGER NOT NULL,
  question_id     TEXT NOT NULL,
  delta           INTEGER NOT NULL,
  reason          TEXT NOT NULL CHECK (reason IN ('correct', 'partial', 'incorrect', 'no_answer', 'poll', 'manual')),
  created_at      INTEGER NOT NULL,
  UNIQUE (session_id, player_id, question_index)
);
INSERT INTO score_events_v5 (id, session_id, player_id, question_index, question_id, delta, reason, created_at)
  SELECT id, session_id, player_id, question_index, question_id, delta, reason, created_at FROM score_events;
DROP TABLE score_events;
ALTER TABLE score_events_v5 RENAME TO score_events;
CREATE INDEX score_events_session ON score_events(session_id);
