/**
 * SQL access for live sessions. Every function is synchronous (node:sqlite) so callers
 * can compose them inside a single tx().
 */
import type { DB } from '../db/db.ts';
import { all, one, run } from '../db/db.ts';
import { EMPTY_STREAK, nextStreak, rankPlayers, type StreakState } from '../../shared/scoring.ts';
import { isThemeName } from '../../shared/theme.ts';
import type { AnswerOutcome, GamePhase, QuestionType, QuizSnapshot, SessionStatus, ThemeName } from '../../shared/types.ts';
import type { AnswerRecord, SessionState } from './model.ts';

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

export interface SessionRow {
  id: string;
  snapshot_id: string;
  quiz_id: string;
  host_id: string;
  pin: string;
  phase: GamePhase;
  status: SessionStatus;
  current_index: number;
  countdown_ends_at: number | null;
  question_opened_at: number | null;
  deadline: number | null;
  paused_from: GamePhase | null;
  paused_remaining_ms: number | null;
  join_locked: number;
  created_at: number;
  updated_at: number;
  started_at: number | null;
  ended_at: number | null;
  /** Migration 004; CHECK-constrained to the ThemeName values. */
  theme: ThemeName;
}

/** The session's stored theme (falls back to 'classic', the look every pre-theme session had). */
export function rowTheme(row: { theme?: unknown }): ThemeName {
  return isThemeName(row.theme) ? row.theme : 'classic';
}

export interface PlayerRow {
  id: string;
  session_id: string;
  nickname: string;
  nickname_key: string;
  reconnect_token_hash: string;
  total_score: number;
  last_rank: number | null;
  kicked: number;
  joined_at: number;
  last_seen_at: number;
}

export interface ScoreEventRow {
  player_id: string;
  question_index: number;
  delta: number;
  reason: ScoreReason;
}

/**
 * score_events.reason: the answer's outcome ('partial' since migration 005). The CHECK constraint
 * also allows 'manual', which is reserved and never written.
 */
export type ScoreReason = AnswerOutcome;

interface AnswerRow {
  player_id: string;
  question_index: number;
  selected_option_ids: string;
  submission_id: string;
  received_at: number;
  response_ms: number;
  is_correct: number | null;
  /** Migration 005; NULL for polls and for answers stored before partial credit existed. */
  accuracy: number | null;
  awarded_points: number;
}

/** True for SQLite UNIQUE / PRIMARY KEY constraint violations. */
export function isUniqueViolation(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { errcode?: number }).errcode;
  return code === 2067 || code === 1555 || /UNIQUE constraint failed/i.test(err.message);
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

export function getSessionRow(db: DB, sessionId: string): SessionRow | undefined {
  return one<SessionRow>(db, 'SELECT * FROM game_sessions WHERE id = ?', sessionId);
}

/** Active sessions, most recently updated first (restore hydrates from the top, up to its caps). */
export function listActiveSessionRows(db: DB): SessionRow[] {
  return all<SessionRow>(db, "SELECT * FROM game_sessions WHERE status = 'active' ORDER BY updated_at DESC, created_at DESC");
}

/** Same columns GameSession.end('expired') writes. */
const EXPIRE_SET = `phase = 'CANCELLED', status = 'expired', ended_at = ?, updated_at = ?,
  countdown_ends_at = NULL, paused_from = NULL, paused_remaining_ms = NULL`;

/**
 * Restore housekeeping in ONE statement, without hydrating anything: expires active sessions idle
 * since before `idleBefore`, and never-started LOBBY sessions whose last activity (session row or
 * any player's join / last seen) is before `staleLobbyBefore`. Returns the number expired.
 */
export function expireStaleSessionRows(db: DB, now: number, idleBefore: number, staleLobbyBefore: number): number {
  const res = run(
    db,
    `UPDATE game_sessions SET ${EXPIRE_SET}
     WHERE status = 'active' AND (
       updated_at < ?
       OR (phase = 'LOBBY' AND started_at IS NULL
           AND MAX(updated_at, COALESCE((SELECT MAX(p.last_seen_at) FROM players p WHERE p.session_id = game_sessions.id), 0)) < ?)
     )`,
    now,
    now,
    idleBefore,
    staleLobbyBefore,
  );
  return Number(res.changes);
}

/** Expire specific active sessions (call inside tx() for many ids). */
export function expireSessionRows(db: DB, sessionIds: readonly string[], now: number): void {
  const stmt = db.prepare(`UPDATE game_sessions SET ${EXPIRE_SET} WHERE id = ? AND status = 'active'`);
  for (const id of sessionIds) stmt.run(now, now, id);
}

/** PINs of sessions that ended at or after `since` (latest end per PIN): the `limit` most recent, oldest first. */
export function listRecentlyEndedPins(db: DB, since: number, limit: number): { pin: string; ended_at: number }[] {
  return all<{ pin: string; ended_at: number }>(
    db,
    `SELECT pin, ended_at FROM (
       SELECT pin, MAX(ended_at) AS ended_at FROM game_sessions
       WHERE status != 'active' AND ended_at >= ? GROUP BY pin ORDER BY ended_at DESC LIMIT ?
     ) ORDER BY ended_at ASC`,
    since,
    limit,
  );
}

export function getSnapshotContent(db: DB, snapshotId: string): QuizSnapshot | undefined {
  const row = one<{ content: string }>(db, 'SELECT content FROM quiz_snapshots WHERE id = ?', snapshotId);
  return row ? (JSON.parse(row.content) as QuizSnapshot) : undefined;
}

export function rowToState(row: SessionRow): SessionState {
  return {
    phase: row.phase,
    status: row.status,
    currentIndex: row.current_index,
    countdownEndsAt: row.countdown_ends_at,
    questionOpenedAt: row.question_opened_at,
    deadline: row.deadline,
    pausedFrom: row.paused_from,
    pausedRemainingMs: row.paused_remaining_ms,
    joinLocked: row.join_locked === 1,
    startedAt: row.started_at,
    endedAt: row.ended_at,
  };
}

/** Inserts a new LOBBY session. Throws a UNIQUE violation when the PIN is taken by an active session. */
export function insertSessionRow(
  db: DB,
  s: { id: string; snapshotId: string; quizId: string; hostId: string; pin: string; theme: ThemeName; now: number },
): void {
  run(
    db,
    `INSERT INTO game_sessions (id, snapshot_id, quiz_id, host_id, pin, theme, phase, status, current_index, join_locked, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'LOBBY', 'active', -1, 0, ?, ?)`,
    s.id,
    s.snapshotId,
    s.quizId,
    s.hostId,
    s.pin,
    s.theme,
    s.now,
    s.now,
  );
}

export function persistSessionState(db: DB, sessionId: string, st: SessionState, now: number): void {
  run(
    db,
    `UPDATE game_sessions SET phase = ?, status = ?, current_index = ?, countdown_ends_at = ?, question_opened_at = ?,
       deadline = ?, paused_from = ?, paused_remaining_ms = ?, join_locked = ?, started_at = ?, ended_at = ?, updated_at = ?
     WHERE id = ?`,
    st.phase,
    st.status,
    st.currentIndex,
    st.countdownEndsAt,
    st.questionOpenedAt,
    st.deadline,
    st.pausedFrom,
    st.pausedRemainingMs,
    st.joinLocked ? 1 : 0,
    st.startedAt,
    st.endedAt,
    now,
    sessionId,
  );
}

// ---------------------------------------------------------------------------
// Players
// ---------------------------------------------------------------------------

export function loadPlayers(db: DB, sessionId: string): PlayerRow[] {
  return all<PlayerRow>(db, 'SELECT * FROM players WHERE session_id = ? ORDER BY joined_at, id', sessionId);
}

/** Throws a UNIQUE violation when the nickname key is already used in the session. */
export function insertPlayerRow(
  db: DB,
  p: { id: string; sessionId: string; nickname: string; nicknameKey: string; tokenHash: string; now: number },
): void {
  run(
    db,
    `INSERT INTO players (id, session_id, nickname, nickname_key, reconnect_token_hash, total_score, kicked, joined_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)`,
    p.id,
    p.sessionId,
    p.nickname,
    p.nicknameKey,
    p.tokenHash,
    p.now,
    p.now,
  );
}

/** Reconnect token hash of a player in a session (cheap auth check before hydrating an ended session). */
export function getPlayerTokenHash(db: DB, sessionId: string, playerId: string): string | undefined {
  return one<{ reconnect_token_hash: string }>(db, 'SELECT reconnect_token_hash FROM players WHERE id = ? AND session_id = ?', playerId, sessionId)
    ?.reconnect_token_hash;
}

export function updatePlayerToken(db: DB, playerId: string, tokenHash: string, now: number): void {
  run(db, 'UPDATE players SET reconnect_token_hash = ?, last_seen_at = ? WHERE id = ?', tokenHash, now, playerId);
}

export function markPlayerKicked(db: DB, playerId: string, now: number): void {
  run(db, 'UPDATE players SET kicked = 1, last_seen_at = ? WHERE id = ?', now, playerId);
}

export function touchPlayer(db: DB, playerId: string, now: number): void {
  run(db, 'UPDATE players SET last_seen_at = ? WHERE id = ?', now, playerId);
}

// ---------------------------------------------------------------------------
// Answers
// ---------------------------------------------------------------------------

function answerFromRow(r: AnswerRow): AnswerRecord {
  return {
    playerId: r.player_id,
    questionIndex: r.question_index,
    optionIds: JSON.parse(r.selected_option_ids) as string[],
    submissionId: r.submission_id,
    receivedAt: r.received_at,
    responseMs: r.response_ms,
    correct: r.is_correct === null ? null : r.is_correct === 1,
    // Older answers were all-or-nothing: is_correct alone says how much credit they earned.
    accuracy: r.accuracy ?? (r.is_correct === null ? null : r.is_correct === 1 ? 1 : 0),
    points: r.awarded_points,
  };
}

export function loadAnswers(db: DB, sessionId: string, questionIndex: number): AnswerRecord[] {
  return all<AnswerRow>(
    db,
    `SELECT player_id, question_index, selected_option_ids, submission_id, received_at, response_ms, is_correct, accuracy, awarded_points
     FROM answers WHERE session_id = ? AND question_index = ?`,
    sessionId,
    questionIndex,
  ).map(answerFromRow);
}

export function loadAllAnswers(db: DB, sessionId: string): AnswerRecord[] {
  return all<AnswerRow>(
    db,
    `SELECT player_id, question_index, selected_option_ids, submission_id, received_at, response_ms, is_correct, accuracy, awarded_points
     FROM answers WHERE session_id = ? ORDER BY question_index, received_at`,
    sessionId,
  ).map(answerFromRow);
}

/** Throws a UNIQUE violation when the player already answered this question. */
export function insertAnswerRow(db: DB, sessionId: string, questionId: string, a: AnswerRecord, id: string): void {
  run(
    db,
    `INSERT INTO answers (id, session_id, question_index, question_id, player_id, selected_option_ids, submission_id,
       received_at, response_ms, is_correct, accuracy, awarded_points)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    sessionId,
    a.questionIndex,
    questionId,
    a.playerId,
    JSON.stringify(a.optionIds),
    a.submissionId,
    a.receivedAt,
    a.responseMs,
    a.correct === null ? null : a.correct ? 1 : 0,
    a.accuracy,
    a.points,
  );
}

// ---------------------------------------------------------------------------
// Scores
// ---------------------------------------------------------------------------

export interface ScoreCommit {
  eventId: string;
  playerId: string;
  delta: number;
  reason: ScoreReason;
  newTotal: number;
  newRank: number;
}

/** Writes score events + player totals/ranks. Call inside tx(). */
export function writeScores(db: DB, sessionId: string, questionIndex: number, questionId: string, commits: ScoreCommit[], now: number): void {
  const insertEvent = db.prepare(
    `INSERT INTO score_events (id, session_id, player_id, question_index, question_id, delta, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const updatePlayer = db.prepare('UPDATE players SET total_score = ?, last_rank = ? WHERE id = ?');
  for (const c of commits) {
    insertEvent.run(c.eventId, sessionId, c.playerId, questionIndex, questionId, c.delta, c.reason, now);
    updatePlayer.run(c.newTotal, c.newRank, c.playerId);
  }
}

export function loadScoreEvents(db: DB, sessionId: string): ScoreEventRow[] {
  return all<ScoreEventRow>(
    db,
    'SELECT player_id, question_index, delta, reason FROM score_events WHERE session_id = ? ORDER BY question_index',
    sessionId,
  );
}

/**
 * Index of the most recently locked (scored) question, derived from the persisted phase.
 * CANCELLED can happen anywhere, so it falls back to the score audit trail.
 */
export function lastLockedIndexFor(state: SessionState, events: readonly ScoreEventRow[]): number {
  switch (state.phase) {
    case 'LOBBY':
      return -1;
    case 'COUNTDOWN':
    case 'QUESTION_OPEN':
    case 'PAUSED':
      return state.currentIndex - 1;
    case 'ANSWER_LOCKED':
    case 'REVEAL':
    case 'LEADERBOARD':
    case 'FINISHED':
      return state.currentIndex;
    case 'CANCELLED':
      return events.reduce((max, e) => Math.max(max, e.question_index), -1);
  }
}

/**
 * Reconstructs `previousRank` and `lastPoints` (not stored as columns) from score events:
 *   lastPoints   = delta on the last locked question
 *   previousRank = the rank each player got at the PREVIOUS locked question, i.e. the competition
 *                  rank among everyone scored at that lock (players kicked since then included, as
 *                  they were in the live ranking), of their score at that point. This equals the
 *                  `last_rank` saved at the previous lock, which is what the live session shows.
 */
export function rankHistory(
  players: readonly PlayerRow[],
  events: readonly ScoreEventRow[],
  lastLockedIndex: number,
): { previousRanks: Map<string, number>; lastPoints: Map<string, number> } {
  const lastPoints = new Map<string, number>();
  let previousIndex = -1;
  for (const e of events) {
    if (e.question_index === lastLockedIndex) lastPoints.set(e.player_id, e.delta);
    else if (e.question_index < lastLockedIndex) previousIndex = Math.max(previousIndex, e.question_index);
  }
  const scoredAtPrevious = new Set(events.filter((e) => e.question_index === previousIndex).map((e) => e.player_id));
  // A player kicked after the previous lock has no event at lastLockedIndex: total_score is still that lock's total.
  const before = players
    .filter((p) => scoredAtPrevious.has(p.id))
    .map((p) => ({ playerId: p.id, nickname: p.nickname, score: p.total_score - (lastPoints.get(p.id) ?? 0) }));
  const previousRanks = new Map<string, number>();
  for (const r of rankPlayers(before)) previousRanks.set(r.playerId, r.rank);
  return { previousRanks, lastPoints };
}

/**
 * Rebuilds every player's answer streak (not stored as columns) from the score audit trail,
 * replaying the live rule (nextStreak) question by question: 'correct' extends a streak; 'partial',
 * 'incorrect' and 'no_answer' end it; poll questions (by snapshot type) are skipped. `streakLost`
 * describes the latest locked question only, so it is cleared for anyone without an event there.
 */
export function streakHistory(
  events: readonly ScoreEventRow[],
  questionType: (index: number) => QuestionType | undefined,
  lastLockedIndex: number,
): Map<string, StreakState> {
  const out = new Map<string, StreakState>();
  const lastIndex = new Map<string, number>();
  for (const e of [...events].sort((a, b) => a.question_index - b.question_index)) {
    const type = questionType(e.question_index) ?? (e.reason === 'poll' ? 'poll' : 'single');
    out.set(e.player_id, nextStreak(out.get(e.player_id) ?? EMPTY_STREAK, type, e.reason));
    lastIndex.set(e.player_id, e.question_index);
  }
  for (const [id, s] of out) if (s.streakLost !== 0 && lastIndex.get(id) !== lastLockedIndex) out.set(id, { ...s, streakLost: 0 });
  return out;
}
