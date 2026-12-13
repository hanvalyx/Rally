-- Rally initial schema (SQLite dialect; kept close to portable SQL for a later Postgres move).
-- Timestamps are epoch milliseconds (INTEGER). IDs are UUID strings.

CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name  TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

-- Server-side login sessions. Only a SHA-256 hash of the cookie token is stored.
CREATE TABLE auth_sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
CREATE INDEX auth_sessions_user ON auth_sessions(user_id);

CREATE TABLE quizzes (
  id                      TEXT PRIMARY KEY,
  owner_id                TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title                   TEXT NOT NULL,
  description             TEXT NOT NULL DEFAULT '',
  meta_revision           INTEGER NOT NULL DEFAULT 1,  -- bumps on title/description change
  structure_revision      INTEGER NOT NULL DEFAULT 1,  -- bumps on add/delete/reorder
  published_version       INTEGER,                     -- latest snapshot version, NULL = never published
  has_unpublished_changes INTEGER NOT NULL DEFAULT 1,
  created_at              INTEGER NOT NULL,
  updated_at              INTEGER NOT NULL,
  deleted_at              INTEGER                      -- soft delete keeps snapshots/sessions/media valid
);
CREATE INDEX quizzes_owner ON quizzes(owner_id);

CREATE TABLE invites (
  id          TEXT PRIMARY KEY,
  quiz_id     TEXT NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,                    -- SHA-256 of the random token; plaintext never stored
  role        TEXT NOT NULL CHECK (role IN ('host', 'editor')),
  label       TEXT NOT NULL DEFAULT '',
  created_by  TEXT NOT NULL REFERENCES users(id),
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER,
  max_uses    INTEGER,
  use_count   INTEGER NOT NULL DEFAULT 0,
  revoked_at  INTEGER
);
CREATE INDEX invites_quiz ON invites(quiz_id);

CREATE TABLE quiz_collaborators (
  quiz_id     TEXT NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        TEXT NOT NULL CHECK (role IN ('host', 'editor')),
  invite_id   TEXT REFERENCES invites(id) ON DELETE SET NULL,
  added_by    TEXT REFERENCES users(id),
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (quiz_id, user_id)
);
CREATE INDEX quiz_collaborators_user ON quiz_collaborators(user_id);

-- Uploaded images. `key` is the random storage file name (e.g. "Xy9...Q.webp").
CREATE TABLE media (
  key          TEXT PRIMARY KEY,
  quiz_id      TEXT NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  uploader_id  TEXT NOT NULL REFERENCES users(id),
  mime         TEXT NOT NULL,
  size_bytes   INTEGER NOT NULL,
  width        INTEGER NOT NULL,
  height       INTEGER NOT NULL,
  created_at   INTEGER NOT NULL
);
CREATE INDEX media_quiz ON media(quiz_id);

CREATE TABLE questions (
  id            TEXT PRIMARY KEY,
  quiz_id       TEXT NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  position      INTEGER NOT NULL,
  type          TEXT NOT NULL CHECK (type IN ('single', 'multi', 'truefalse', 'poll')),
  prompt        TEXT NOT NULL DEFAULT '',
  image_key     TEXT,
  image_alt     TEXT NOT NULL DEFAULT '',
  duration_sec  INTEGER NOT NULL DEFAULT 20,
  points        INTEGER NOT NULL DEFAULT 1000,
  explanation   TEXT NOT NULL DEFAULT '',
  revision      INTEGER NOT NULL DEFAULT 1,
  updated_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX questions_quiz_position ON questions(quiz_id, position);

CREATE TABLE options (
  question_id  TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  id           TEXT NOT NULL,
  position     INTEGER NOT NULL,
  text         TEXT NOT NULL DEFAULT '',
  image_key    TEXT,
  image_alt    TEXT NOT NULL DEFAULT '',
  is_correct   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (question_id, id)
);

-- Immutable published content. Live sessions only ever read snapshots.
CREATE TABLE quiz_snapshots (
  id            TEXT PRIMARY KEY,
  quiz_id       TEXT NOT NULL REFERENCES quizzes(id),
  version       INTEGER NOT NULL,
  content       TEXT NOT NULL,                         -- JSON QuizSnapshot
  published_by  TEXT NOT NULL REFERENCES users(id),
  created_at    INTEGER NOT NULL,
  UNIQUE (quiz_id, version)
);

CREATE TABLE game_sessions (
  id                   TEXT PRIMARY KEY,
  snapshot_id          TEXT NOT NULL REFERENCES quiz_snapshots(id),
  quiz_id              TEXT NOT NULL REFERENCES quizzes(id),
  host_id              TEXT NOT NULL REFERENCES users(id),
  pin                  TEXT NOT NULL,
  phase                TEXT NOT NULL,
  status               TEXT NOT NULL CHECK (status IN ('active', 'finished', 'cancelled', 'expired')),
  current_index        INTEGER NOT NULL DEFAULT -1,
  countdown_ends_at    INTEGER,
  question_opened_at   INTEGER,
  deadline             INTEGER,
  paused_from          TEXT,
  paused_remaining_ms  INTEGER,
  join_locked          INTEGER NOT NULL DEFAULT 0,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL,
  started_at           INTEGER,
  ended_at             INTEGER
);
-- A PIN is unique among ACTIVE sessions only; finished sessions release it.
CREATE UNIQUE INDEX game_sessions_active_pin ON game_sessions(pin) WHERE status = 'active';
CREATE INDEX game_sessions_quiz ON game_sessions(quiz_id);
CREATE INDEX game_sessions_host ON game_sessions(host_id);

CREATE TABLE players (
  id                    TEXT PRIMARY KEY,
  session_id            TEXT NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  nickname              TEXT NOT NULL,
  nickname_key          TEXT NOT NULL,                 -- normalized for uniqueness
  reconnect_token_hash  TEXT NOT NULL,                 -- SHA-256; plaintext only on the player's device
  total_score           INTEGER NOT NULL DEFAULT 0,
  last_rank             INTEGER,                       -- rank after the latest scored question
  kicked                INTEGER NOT NULL DEFAULT 0,
  joined_at             INTEGER NOT NULL,
  last_seen_at          INTEGER NOT NULL,
  UNIQUE (session_id, nickname_key)
);
CREATE INDEX players_session ON players(session_id);

-- First valid submission per (session, player, question) wins.
CREATE TABLE answers (
  id                   TEXT PRIMARY KEY,
  session_id           TEXT NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  question_index       INTEGER NOT NULL,
  question_id          TEXT NOT NULL,
  player_id            TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  selected_option_ids  TEXT NOT NULL,                  -- JSON array of option ids
  submission_id        TEXT NOT NULL,                  -- client idempotency key
  received_at          INTEGER NOT NULL,               -- server clock
  response_ms          INTEGER NOT NULL,               -- received_at - question_opened_at
  is_correct           INTEGER,                        -- NULL for polls
  awarded_points       INTEGER NOT NULL DEFAULT 0,
  UNIQUE (session_id, player_id, question_index)
);
CREATE INDEX answers_session_question ON answers(session_id, question_index);

-- Audit trail of every score change (one row per player per closed question).
CREATE TABLE score_events (
  id              TEXT PRIMARY KEY,
  session_id      TEXT NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  player_id       TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  question_index  INTEGER NOT NULL,
  question_id     TEXT NOT NULL,
  delta           INTEGER NOT NULL,
  reason          TEXT NOT NULL CHECK (reason IN ('correct', 'incorrect', 'no_answer', 'poll', 'manual')),
  created_at      INTEGER NOT NULL,
  UNIQUE (session_id, player_id, question_index)
);
CREATE INDEX score_events_session ON score_events(session_id);
