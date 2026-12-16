/**
 * Internal (server-only) game-engine types. Wire types live in shared/types.ts.
 */
import type { AnswerOutcome, GamePhase, QuestionType, SessionStatus, SocketError, SocketErrorCode } from '../../shared/types.ts';

/** Injectable time source. Every deadline / response time is computed from this clock. */
export interface Clock {
  now(): number;
}

export const systemClock: Clock = { now: () => Date.now() };

/** In-memory player state (mirrors the `players` row + live socket bindings). */
export interface PlayerState {
  id: string;
  nickname: string;
  nicknameKey: string;
  /** SHA-256 hex of the reconnect token. */
  tokenHash: string;
  score: number;
  /** Rank after the most recently locked question (players.last_rank). */
  lastRank: number | null;
  /** Rank before the most recently locked question (for rank-movement arrows). */
  previousRank: number | null;
  /** Points earned on the most recently locked question. */
  lastPoints: number;
  /** Consecutive FULLY correct answers up to the most recently locked question (polls skipped). */
  streak: number;
  /** Longest streak so far in this game. */
  bestStreak: number;
  /** The streak the most recently locked question ended, when it was 2 or more; else 0. */
  streakLost: number;
  kicked: boolean;
  joinedAt: number;
  /** Live socket ids bound to this player; `connected` = size > 0. */
  sockets: Set<string>;
  /**
   * When the player's last socket went away (or the server restarted); null while connected.
   * Auto-lock still waits for a player inside the reconnect grace (a page refresh or network blip).
   */
  disconnectedAt: number | null;
}

/**
 * How long auto-lock keeps waiting for an unanswered player whose connection just dropped
 * (page refresh, Wi-Fi blip, server restart). Default for GameManager.reconnectGraceMs.
 */
export const RECONNECT_GRACE_MS = 5_000;

/** Transitions / broadcasts slower than this are logged as 'slow_game_op'. */
export const SLOW_OP_MS = 100;

/** An accepted answer for the current question. */
export interface AnswerRecord {
  playerId: string;
  questionIndex: number;
  optionIds: string[];
  submissionId: string;
  receivedAt: number;
  responseMs: number;
  /** null for polls; true only when FULLY correct (multi-select partial credit is false). */
  correct: boolean | null;
  /**
   * Credit for the selection, 0–1 (answers.accuracy); null for polls. Answers stored before
   * partial credit existed have no accuracy column value: derived from is_correct (1 or 0).
   */
  accuracy: number | null;
  points: number;
}

/** How a player's (possibly missing) answer to a question of `type` was judged. */
export function answerOutcome(type: QuestionType, a: Pick<AnswerRecord, 'correct' | 'accuracy'> | undefined | null): AnswerOutcome {
  if (!a) return 'no_answer';
  if (type === 'poll') return 'poll';
  if (a.correct === true) return 'correct';
  return (a.accuracy ?? 0) > 0 ? 'partial' : 'incorrect';
}

/** The mutable `game_sessions` columns, persisted on every transition. */
export interface SessionState {
  phase: GamePhase;
  status: SessionStatus;
  currentIndex: number;
  countdownEndsAt: number | null;
  questionOpenedAt: number | null;
  deadline: number | null;
  pausedFrom: GamePhase | null;
  pausedRemainingMs: number | null;
  joinLocked: boolean;
  startedAt: number | null;
  endedAt: number | null;
}

/** Transport used by sessions to push messages (implemented over the '/game' namespace). */
export interface GameEmitter {
  /** Emit to a room (a socket id is also a valid room). */
  toRoom(room: string, event: string, payload: unknown): void;
  /** Disconnect every socket in a room. */
  disconnectRoom(room: string): void;
}

/** A no-op emitter, used for read-only (hydrated, terminal) sessions. */
export const nullEmitter: GameEmitter = {
  toRoom() {},
  disconnectRoom() {},
};

/** Socket.IO room names (docs/ARCHITECTURE.md §8). */
export const rooms = {
  host: (sessionId: string) => `game:${sessionId}:host`,
  display: (sessionId: string) => `game:${sessionId}:display`,
  players: (sessionId: string) => `game:${sessionId}:players`,
  player: (playerId: string) => `player:${playerId}`,
};

export function socketError(code: SocketErrorCode, message: string): SocketError {
  return { ok: false, code, message };
}

/** Same error for an unknown player and a wrong reconnect token (no enumeration). */
export function invalidPlayerToken(): SocketError {
  return socketError('unauthorized', 'This player session is no longer valid — join again');
}

export function isSocketError(v: unknown): v is SocketError {
  return typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false;
}
