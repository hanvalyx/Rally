-- Collaborators who lost access to a quiz (removed by the owner, or left on their own).
-- Invites created at or before revoked_at can no longer be redeemed by that user, so an old
-- link still in their browser history cannot bring them back; the owner must issue a new
-- invite. The row is kept when the user rejoins through such a newer invite (so an old link
-- cannot upgrade them either); a later removal moves revoked_at forward.
CREATE TABLE quiz_access_revocations (
  quiz_id     TEXT NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  revoked_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
  revoked_at  INTEGER NOT NULL,
  PRIMARY KEY (quiz_id, user_id)
);
