/**
 * One live game session: server-authoritative phase, clock, answers and scoring.
 *
 * Every phase change goes through nextPhase() from shared/machine.ts, is persisted to
 * game_sessions, and is broadcast as a full role-specific view ('session_state').
 * Methods that the socket layer must acknowledge before broadcasting (join, resume,
 * answer, host actions) are split into a validating/mutating step and a broadcast step
 * so the namespace can send the ack first.
 */
import type { AppConfig } from '../config.ts';
import type { DB } from '../db/db.ts';
import { tx } from '../db/db.ts';
import { newId, randomToken, safeEqual, sha256 } from '../lib/crypto.ts';
import { logger } from '../lib/log.ts';
import { ANSWER_GRACE_MS, LIMITS } from '../../shared/constants.ts';
import { isTerminal, nextPhase, type GameAction } from '../../shared/machine.ts';
import { nextStreak, rankPlayers, scoreAnswer } from '../../shared/scoring.ts';
import { nicknameKey } from '../../shared/validation.ts';
import { DEFAULT_CAST } from '../../shared/cast.ts';
import { sameCastViews } from '../cast/repo.ts';
import type {
  AnswerAck,
  AnswerSubmitRequest,
  CastMemberView,
  GameEventName,
  GamePhase,
  PlayerJoinOk,
  QuizSnapshot,
  SessionStateMessage,
  SessionStatus,
  SnapshotQuestion,
  SocketAck,
  SocketError,
  ThemeName,
} from '../../shared/types.ts';
import {
  answerOutcome,
  invalidPlayerToken,
  rooms,
  SLOW_OP_MS,
  socketError,
  type AnswerRecord,
  type Clock,
  type GameEmitter,
  type PlayerState,
  type SessionState,
} from './model.ts';
import {
  insertAnswerRow,
  insertPlayerRow,
  isUniqueViolation,
  markPlayerKicked,
  persistSessionState,
  touchPlayer,
  updatePlayerToken,
  writeScores,
  type ScoreCommit,
} from './repo.ts';
import { correctOptionIds, createViewSet, type ViewSet } from './views.ts';

/** Collaborators a session needs; provided by GameManager. */
export interface SessionDeps {
  db: DB;
  config: Pick<AppConfig, 'countdownMs'>;
  emitter: GameEmitter;
  /** Getter so a clock swapped on the manager (tests) is picked up immediately. */
  clock(): Clock;
  /** Reconnect grace for auto-lock (getter for the same reason). */
  reconnectGraceMs(): number;
  /** Called once when the session reaches a terminal phase. */
  onTerminal(session: GameSession): void;
  /** True after GameManager.shutdown(): no more DB writes, timers or broadcasts. */
  isClosed(): boolean;
}

export interface GameSessionInit {
  id: string;
  quizId: string;
  hostId: string;
  pin: string;
  /** Look for everyone in this game (game_sessions.theme), fixed at creation. */
  theme: ThemeName;
  /** The host's Christmas cast at creation / hydration (default: DEFAULT_CAST). Refreshed via setCast(). */
  cast?: readonly CastMemberView[];
  snapshotId: string;
  snapshot: QuizSnapshot;
  createdAt: number;
  origin: string;
  state: SessionState;
  players?: PlayerState[];
  /** Accepted answers for the current question. */
  answers?: AnswerRecord[];
  lastLockedIndex?: number;
  lastActivityAt?: number;
}

/** Host actions that a session understands (subset of GameAction exposed to hosts). */
export type HostAction = 'start' | 'close' | 'show_leaderboard' | 'next' | 'finish' | 'pause' | 'resume' | 'cancel';

/** Phases in which the current question has already been closed. */
const CLOSED_PHASES: readonly GamePhase[] = ['ANSWER_LOCKED', 'REVEAL', 'LEADERBOARD', 'FINISHED'];

/** How long a player:join `joinId` can be replayed (a retry after a lost ack). */
const JOIN_REPLAY_MS = 2 * 60_000;

const WRONG_PHASE_MESSAGES: Record<HostAction, string> = {
  start: 'The game has already started',
  close: 'There is no open question to close',
  show_leaderboard: 'The leaderboard can be shown after the answer is revealed',
  next: 'Next is available from the leaderboard when more questions remain',
  finish: 'The game can be finished from the leaderboard',
  pause: 'Only the countdown or an open question can be paused',
  resume: 'The game is not paused',
  cancel: 'The game has already ended',
};

export class GameSession {
  readonly id: string;
  readonly quizId: string;
  readonly hostId: string;
  readonly pin: string;
  /** Look for everyone in this game; copied into every view (StageView.theme / PlayerView.theme). */
  readonly theme: ThemeName;
  /**
   * The HOST's Christmas cast (public fields only), cached for StageView.cast / JoinLookup.cast.
   * Replaced through setCast() when the host edits it (GameManager.castChanged); never mutated in place.
   */
  cast: readonly CastMemberView[];
  readonly snapshotId: string;
  /** Shared (read-only) with every other in-memory session of the same snapshot. */
  readonly snapshot: QuizSnapshot;
  readonly createdAt: number;
  /** Public origin used to build the join URL (refreshed whenever the host attaches). */
  origin: string;
  state: SessionState;
  readonly players = new Map<string, PlayerState>();
  /** Accepted answers for the CURRENT question, keyed by playerId. */
  readonly answers = new Map<string, AnswerRecord>();
  /** Index of the most recently locked (scored) question; -1 if none. */
  lastLockedIndex: number;
  lastActivityAt: number;

  private readonly deps: SessionDeps;
  private readonly nicknameKeys = new Set<string>();
  /** joinId -> player, for replaying a join whose ack never reached the phone. */
  private readonly recentJoins = new Map<string, { playerId: string; at: number }>();
  /** Phase timer (countdown end / question deadline). */
  private timer: NodeJS.Timeout | null = null;
  /** Re-check of auto-lock once an unanswered player's reconnect grace runs out. */
  private autoLockTimer: NodeJS.Timeout | null = null;
  /** Server-side answer handling time (logged with session_ended). */
  private readonly answerStats = { count: 0, totalMs: 0, maxMs: 0 };

  constructor(init: GameSessionInit, deps: SessionDeps) {
    this.id = init.id;
    this.quizId = init.quizId;
    this.hostId = init.hostId;
    this.pin = init.pin;
    this.theme = init.theme;
    this.cast = init.cast ?? DEFAULT_CAST;
    this.snapshotId = init.snapshotId;
    this.snapshot = init.snapshot;
    this.createdAt = init.createdAt;
    this.origin = init.origin;
    this.state = { ...init.state };
    this.lastLockedIndex = init.lastLockedIndex ?? -1;
    this.deps = deps;
    this.lastActivityAt = init.lastActivityAt ?? deps.clock().now();
    for (const p of init.players ?? []) {
      this.players.set(p.id, p);
      this.nicknameKeys.add(p.nicknameKey);
    }
    for (const a of init.answers ?? []) if (a.questionIndex === this.state.currentIndex) this.answers.set(a.playerId, a);
  }

  // -------------------------------------------------------------------------
  // Queries
  // -------------------------------------------------------------------------

  get phase(): GamePhase {
    return this.state.phase;
  }

  get joinUrl(): string {
    return `${this.origin}/join/${this.pin}`;
  }

  get totalQuestions(): number {
    return this.snapshot.questions.length;
  }

  get currentQuestion(): SnapshotQuestion | null {
    return this.snapshot.questions[this.state.currentIndex] ?? null;
  }

  isTerminal(): boolean {
    return isTerminal(this.state.phase);
  }

  activePlayers(): PlayerState[] {
    return [...this.players.values()].filter((p) => !p.kicked);
  }

  /** Whether a new player could join right now (for GET /api/join/:pin). */
  joinability(): { joinable: boolean; reason?: 'locked' | 'ended' } {
    if (this.isTerminal()) return { joinable: false, reason: 'ended' };
    if (this.state.joinLocked || this.activePlayers().length >= LIMITS.maxPlayersPerSession) return { joinable: false, reason: 'locked' };
    return { joinable: true };
  }

  views(): ViewSet {
    return createViewSet(this);
  }

  // -------------------------------------------------------------------------
  // Broadcasting
  // -------------------------------------------------------------------------

  private message<V extends SessionStateMessage['view']>(event: GameEventName, view: V): SessionStateMessage<V> {
    return { event, view, serverNow: this.deps.clock().now() };
  }

  /**
   * Push full views. 'stage' = host + display only (answer counts, connection changes,
   * join lock); 'all' also sends a personal view to every connected, non-kicked player.
   */
  broadcast(event: GameEventName, audience: 'all' | 'stage' = 'all'): void {
    if (this.deps.isClosed()) return;
    this.timed(`broadcast:${event}`, () => {
      const views = this.views();
      const { emitter } = this.deps;
      emitter.toRoom(rooms.host(this.id), 'session_state', this.message(event, views.host()));
      emitter.toRoom(rooms.display(this.id), 'session_state', this.message(event, views.display()));
      if (audience === 'stage') return;
      for (const p of this.players.values()) {
        if (p.kicked || p.sockets.size === 0) continue;
        emitter.toRoom(rooms.player(p.id), 'session_state', this.message(event, views.player(p)));
      }
    });
  }

  /**
   * The host saved or reset their Christmas cast: cache the new one and, while the game is live, push
   * it to the host + display (a stage-only 'roster_updated' broadcast — players' views carry no cast).
   * Not activity: editing the cast never keeps an idle game alive.
   */
  setCast(cast: readonly CastMemberView[]): void {
    if (sameCastViews(this.cast, cast)) return;
    this.cast = cast;
    if (!this.isTerminal()) this.broadcast('roster_updated', 'stage');
  }

  /** Send one role's current view to a single socket (attach / resume). */
  sendState(socketId: string, role: 'host' | 'display' | 'player', event: GameEventName, playerId?: string): void {
    if (this.deps.isClosed()) return;
    const views = this.views();
    let view: SessionStateMessage['view'] | null = null;
    if (role === 'host') view = views.host();
    else if (role === 'display') view = views.display();
    else {
      const p = playerId ? this.players.get(playerId) : undefined;
      if (p) view = views.player(p);
    }
    if (view) this.deps.emitter.toRoom(socketId, 'session_state', this.message(event, view));
  }

  // -------------------------------------------------------------------------
  // Persistence + timers
  // -------------------------------------------------------------------------

  private now(): number {
    return this.deps.clock().now();
  }

  touch(): void {
    this.lastActivityAt = this.now();
  }

  /** Persist the game_sessions columns; every persisted change also counts as activity for idle expiry. */
  private persist(): void {
    const now = this.now();
    persistSessionState(this.deps.db, this.id, this.state, now);
    this.lastActivityAt = now;
  }

  /** Run `fn`, logging it when it takes longer than SLOW_OP_MS (lock commits, broadcast fan-out). */
  private timed<T>(op: string, fn: () => T): T {
    const start = performance.now();
    try {
      return fn();
    } finally {
      const ms = performance.now() - start;
      if (ms >= SLOW_OP_MS) logger.warn('slow_game_op', { sessionId: this.id, op, ms: Math.round(ms), players: this.players.size });
    }
  }

  /** A timer callback that is skipped after shutdown and never throws into the event loop. */
  private guarded(fn: () => void): () => void {
    return () => {
      if (this.deps.isClosed()) return;
      try {
        fn();
      } catch (err) {
        logger.error('game timer failed', { sessionId: this.id, err: err instanceof Error ? err.stack : String(err) });
      }
    };
  }

  private schedule(at: number, fn: () => void): void {
    if (this.timer) clearTimeout(this.timer);
    const delay = Math.max(0, at - this.now());
    const run = this.guarded(fn);
    this.timer = setTimeout(() => {
      this.timer = null;
      run();
    }, delay);
    this.timer.unref();
  }

  private scheduleAutoLockCheck(at: number): void {
    if (this.autoLockTimer) clearTimeout(this.autoLockTimer);
    // +5 ms: never re-check a hair before the grace really ran out.
    const delay = Math.max(0, at - this.now()) + 5;
    const run = this.guarded(() => this.maybeAutoLock());
    this.autoLockTimer = setTimeout(() => {
      this.autoLockTimer = null;
      run();
    }, delay);
    this.autoLockTimer.unref();
  }

  /** Stop every timer of this session (phase timer and auto-lock re-check). */
  clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    if (this.autoLockTimer) clearTimeout(this.autoLockTimer);
    this.timer = null;
    this.autoLockTimer = null;
  }

  private transitionTarget(action: GameAction): GamePhase | null {
    return nextPhase(this.state.phase, action, {
      pausedFrom: this.state.pausedFrom,
      hasMoreQuestions: this.state.currentIndex + 1 < this.totalQuestions,
    });
  }

  // -------------------------------------------------------------------------
  // Host actions
  // -------------------------------------------------------------------------

  /** Validate a host action without side effects. */
  checkHostAction(action: HostAction): SocketError | null {
    if (this.isTerminal()) return socketError('session_ended', 'This game has ended');
    if (!this.transitionTarget(action)) return socketError('wrong_phase', WRONG_PHASE_MESSAGES[action]);
    return null;
  }

  /** Execute a host action (call checkHostAction first). Returns false if it was not applicable. */
  applyHostAction(action: HostAction): boolean {
    this.touch();
    switch (action) {
      case 'start':
      case 'next':
        return this.beginCountdown(action);
      case 'close':
        return this.lock();
      case 'show_leaderboard':
        return this.showLeaderboard();
      case 'finish':
        return this.end('finished');
      case 'pause':
        return this.pauseGame();
      case 'resume':
        return this.resumeGame();
      case 'cancel':
        return this.end('cancelled');
    }
  }

  private beginCountdown(action: 'start' | 'next'): boolean {
    if (this.transitionTarget(action) !== 'COUNTDOWN') return false;
    const now = this.now();
    const st = this.state;
    if (action === 'start') st.startedAt = now;
    st.currentIndex = action === 'start' ? 0 : st.currentIndex + 1;
    st.phase = 'COUNTDOWN';
    st.countdownEndsAt = now + this.deps.config.countdownMs;
    st.questionOpenedAt = null;
    st.deadline = null;
    st.pausedFrom = null;
    st.pausedRemainingMs = null;
    this.answers.clear();
    this.persist();
    this.schedule(st.countdownEndsAt, () => this.openQuestion());
    if (action === 'start') {
      logger.info('session_started', { sessionId: this.id, players: this.activePlayers().length, questions: this.totalQuestions });
    }
    this.broadcast('countdown_started');
    return true;
  }

  /** COUNTDOWN elapsed → QUESTION_OPEN with a server-clock deadline. */
  openQuestion(): boolean {
    const q = this.currentQuestion;
    if (!q || this.transitionTarget('countdown_elapsed') !== 'QUESTION_OPEN') return false;
    const now = this.now();
    const st = this.state;
    st.phase = 'QUESTION_OPEN';
    st.countdownEndsAt = null;
    st.questionOpenedAt = now;
    st.deadline = now + q.durationSec * 1000;
    this.persist();
    this.scheduleLock();
    this.broadcast('question_opened');
    return true;
  }

  /** Lock fires after the grace window so jittery last-moment answers can still land. */
  private scheduleLock(): void {
    if (this.state.deadline === null) return;
    this.schedule(this.state.deadline + ANSWER_GRACE_MS, () => this.lock());
  }

  /**
   * QUESTION_OPEN → ANSWER_LOCKED → REVEAL. Scores for every non-kicked player are committed
   * in ONE transaction together with the ANSWER_LOCKED phase, so a crash can never leave a
   * half-scored question (restore treats ANSWER_LOCKED as "scores committed, reveal pending").
   */
  lock(): boolean {
    const q = this.currentQuestion;
    if (!q || this.transitionTarget('close') !== 'ANSWER_LOCKED') return false;
    return this.timed('lock', () => {
      this.clearTimer();
      const now = this.now();
      const index = this.state.currentIndex;
      const active = this.activePlayers();

      const results = active.map((p) => {
        const a = this.answers.get(p.id);
        const delta = a?.points ?? 0;
        // 'correct' (fully) / 'partial' (multi-select partial credit) / 'incorrect' / 'no_answer' / 'poll'.
        const reason = answerOutcome(q.type, a);
        return { p, delta, reason, total: p.score + delta, streak: nextStreak(p, q.type, reason) };
      });
      const ranks = new Map(
        rankPlayers(results.map((r) => ({ playerId: r.p.id, nickname: r.p.nickname, score: r.total }))).map((r) => [r.playerId, r.rank]),
      );
      const commits: ScoreCommit[] = results.map((r) => ({
        eventId: newId(),
        playerId: r.p.id,
        delta: r.delta,
        reason: r.reason,
        newTotal: r.total,
        newRank: ranks.get(r.p.id)!,
      }));

      const next: SessionState = { ...this.state, phase: 'ANSWER_LOCKED', pausedFrom: null, pausedRemainingMs: null };
      tx(this.deps.db, () => {
        writeScores(this.deps.db, this.id, index, q.id, commits, now);
        persistSessionState(this.deps.db, this.id, next, now);
      });

      // Commit succeeded: apply in memory.
      this.state = next;
      for (const r of results) {
        r.p.score = r.total;
        r.p.previousRank = r.p.lastRank;
        r.p.lastRank = ranks.get(r.p.id)!;
        r.p.lastPoints = r.delta;
        r.p.streak = r.streak.streak;
        r.p.bestStreak = r.streak.bestStreak;
        r.p.streakLost = r.streak.streakLost;
      }
      this.lastLockedIndex = index;
      this.broadcast('question_closed');
      this.reveal();
      return true;
    });
  }

  /** ANSWER_LOCKED → REVEAL (server-internal, right after scores are committed). */
  reveal(): boolean {
    if (this.transitionTarget('reveal') !== 'REVEAL') return false;
    this.state.phase = 'REVEAL';
    this.persist();
    this.broadcast('answer_revealed');
    return true;
  }

  private showLeaderboard(): boolean {
    if (this.transitionTarget('show_leaderboard') !== 'LEADERBOARD') return false;
    this.state.phase = 'LEADERBOARD';
    this.persist();
    this.broadcast('leaderboard_updated');
    return true;
  }

  private pauseGame(): boolean {
    const from = this.state.phase;
    if (this.transitionTarget('pause') !== 'PAUSED') return false;
    const now = this.now();
    const st = this.state;
    const endsAt = from === 'COUNTDOWN' ? st.countdownEndsAt : st.deadline;
    this.clearTimer();
    st.pausedFrom = from;
    st.pausedRemainingMs = Math.max(0, (endsAt ?? now) - now);
    st.phase = 'PAUSED';
    st.countdownEndsAt = null;
    st.deadline = null;
    this.persist();
    this.broadcast('game_paused');
    return true;
  }

  private resumeGame(): boolean {
    const to = this.transitionTarget('resume');
    if (to !== 'COUNTDOWN' && to !== 'QUESTION_OPEN') return false;
    const now = this.now();
    const st = this.state;
    const remaining = st.pausedRemainingMs ?? 0;
    st.phase = to;
    st.pausedFrom = null;
    st.pausedRemainingMs = null;
    if (to === 'COUNTDOWN') {
      st.countdownEndsAt = now + remaining;
      this.persist();
      this.schedule(st.countdownEndsAt, () => this.openQuestion());
      this.broadcast('game_resumed');
    } else {
      const durationMs = (this.currentQuestion?.durationSec ?? 0) * 1000;
      st.deadline = now + remaining;
      // Shift the open time by the pause length so response_ms (and thus points) ignores the pause.
      st.questionOpenedAt = st.deadline - durationMs;
      this.persist();
      this.scheduleLock();
      this.broadcast('game_resumed');
      // Players may have left (or been kicked) during the pause: everyone remaining may have answered.
      this.maybeAutoLock();
    }
    return true;
  }

  /**
   * Any → terminal. 'finished' uses the machine's 'finish' (LEADERBOARD only);
   * 'cancelled' / 'expired' use 'cancel' (any non-terminal phase).
   */
  end(status: Exclude<SessionStatus, 'active'>): boolean {
    const action: GameAction = status === 'finished' ? 'finish' : 'cancel';
    const to = this.transitionTarget(action);
    if (!to) return false;
    this.clearTimer();
    const st = this.state;
    const reachedPhase = st.phase;
    st.phase = to;
    st.status = status;
    st.endedAt = this.now();
    st.countdownEndsAt = null;
    st.pausedFrom = null;
    st.pausedRemainingMs = null;
    this.persist();
    const { count, totalMs, maxMs } = this.answerStats;
    logger.info('session_ended', {
      sessionId: this.id,
      status,
      fromPhase: reachedPhase,
      players: this.activePlayers().length,
      questionsPlayed: this.lastLockedIndex + 1,
      totalQuestions: this.totalQuestions,
      durationMs: st.endedAt - (st.startedAt ?? this.createdAt),
      answers: count,
      answerMsAvg: count ? Math.round((totalMs / count) * 100) / 100 : null,
      answerMsMax: Math.round(maxMs * 100) / 100,
    });
    this.broadcast(status === 'finished' ? 'game_finished' : 'game_cancelled');
    this.deps.onTerminal(this);
    return true;
  }

  setJoinLocked(locked: boolean): void {
    this.touch();
    if (this.state.joinLocked === locked) return;
    this.state.joinLocked = locked;
    this.persist();
  }

  // -------------------------------------------------------------------------
  // Players
  // -------------------------------------------------------------------------

  /**
   * Register a new player (nickname already validated by nicknameSchema). No broadcast.
   * `joinId` (client-generated per nickname attempt) makes the call idempotent: a retry after a
   * lost ack gets the same player back with a fresh token instead of 'nickname_taken'.
   */
  join(nickname: string, socketId: string, joinId?: string): SocketAck<PlayerJoinOk> {
    if (this.isTerminal()) return socketError('session_ended', 'This game has ended');
    const key = nicknameKey(nickname);
    if (joinId) {
      const replay = this.replayJoin(joinId, key, socketId);
      if (replay) return replay;
    }
    if (this.state.joinLocked) return socketError('join_locked', 'The host has locked this game');
    if (this.activePlayers().length >= LIMITS.maxPlayersPerSession) return socketError('join_locked', 'This game is full');
    if (this.nicknameKeys.has(key)) return socketError('nickname_taken', 'That nickname is taken — try another');

    const now = this.now();
    const token = randomToken();
    const player: PlayerState = {
      id: newId(),
      nickname,
      nicknameKey: key,
      tokenHash: sha256(token),
      score: 0,
      lastRank: null,
      previousRank: null,
      lastPoints: 0,
      streak: 0,
      bestStreak: 0,
      streakLost: 0,
      kicked: false,
      joinedAt: now,
      sockets: new Set([socketId]),
      disconnectedAt: null,
    };
    try {
      insertPlayerRow(this.deps.db, { id: player.id, sessionId: this.id, nickname, nicknameKey: key, tokenHash: player.tokenHash, now });
    } catch (err) {
      if (isUniqueViolation(err)) return socketError('nickname_taken', 'That nickname is taken — try another');
      throw err;
    }
    this.players.set(player.id, player);
    this.nicknameKeys.add(key);
    if (joinId) this.recentJoins.set(joinId, { playerId: player.id, at: now });
    this.touch();
    return { ok: true, sessionId: this.id, playerId: player.id, reconnectToken: token };
  }

  /** Same joinId + nickname within JOIN_REPLAY_MS → the same (non-kicked) player, with a rotated token. */
  private replayJoin(joinId: string, key: string, socketId: string): PlayerJoinOk | null {
    const now = this.now();
    for (const [id, j] of this.recentJoins) if (now - j.at > JOIN_REPLAY_MS) this.recentJoins.delete(id);
    const entry = this.recentJoins.get(joinId);
    const p = entry ? this.players.get(entry.playerId) : undefined;
    if (!p || p.kicked || p.nicknameKey !== key) return null;
    // The first token may never have reached the phone; issue a new one and retire the old.
    const token = randomToken();
    const tokenHash = sha256(token);
    updatePlayerToken(this.deps.db, p.id, tokenHash, now);
    p.tokenHash = tokenHash;
    p.sockets.add(socketId);
    p.disconnectedAt = null;
    this.touch();
    return { ok: true, sessionId: this.id, playerId: p.id, reconnectToken: token };
  }

  /** Verify a reconnect token and bind the socket. No broadcast; returns whether the player was offline. */
  resumePlayer(playerId: string, token: string, socketId: string): SocketAck<{ ok: true; sessionId: string; playerId: string; wasOffline: boolean }> {
    const p = this.players.get(playerId);
    // Same error for unknown player and wrong token (no enumeration).
    if (!p || !safeEqual(sha256(token), p.tokenHash)) return invalidPlayerToken();
    if (p.kicked) return socketError('kicked', 'The host removed you from this game');
    const wasOffline = p.sockets.size === 0;
    // Once the game is over there is nothing left to track (ended sessions may be shared, read-only copies).
    if (this.isTerminal()) return { ok: true, sessionId: this.id, playerId: p.id, wasOffline };
    p.sockets.add(socketId);
    p.disconnectedAt = null;
    if (!this.deps.isClosed()) touchPlayer(this.deps.db, p.id, this.now());
    this.touch();
    return { ok: true, sessionId: this.id, playerId: p.id, wasOffline };
  }

  /** Unbind a socket; broadcasts the roster change and re-checks auto-lock when the player goes offline. */
  detachSocket(playerId: string, socketId: string): void {
    const p = this.players.get(playerId);
    if (!p || !p.sockets.delete(socketId) || p.sockets.size > 0) return;
    if (this.deps.isClosed()) return;
    p.disconnectedAt = this.now();
    if (!this.isTerminal()) touchPlayer(this.deps.db, p.id, this.now());
    if (p.kicked) return;
    this.broadcast('roster_updated', 'stage');
    this.maybeAutoLock();
  }

  /** Mark kicked (persisted), notify + disconnect their sockets, and broadcast. */
  kick(playerId: string): SocketError | null {
    const p = this.players.get(playerId);
    if (!p) return socketError('not_found', 'Player not found');
    if (this.isTerminal()) return socketError('session_ended', 'This game has ended');
    this.touch();
    if (p.kicked) return null;
    markPlayerKicked(this.deps.db, p.id, this.now());
    p.kicked = true;
    p.sockets.clear();
    logger.info('player_kicked', { sessionId: this.id, playerId: p.id, phase: this.state.phase });
    const room = rooms.player(p.id);
    this.deps.emitter.toRoom(room, 'kicked', { message: 'The host removed you from this game' });
    this.deps.emitter.disconnectRoom(room);
    this.broadcast('roster_updated');
    this.maybeAutoLock();
    return null;
  }

  // -------------------------------------------------------------------------
  // Answers
  // -------------------------------------------------------------------------

  /**
   * Validate and store an answer (docs §8). Returns the ack and whether a NEW answer was
   * accepted (the caller then acks and calls afterAnswerAccepted()).
   */
  submitAnswer(playerId: string, req: AnswerSubmitRequest): { ack: SocketAck<AnswerAck>; accepted: boolean } {
    const started = performance.now();
    const fail = (code: SocketError['code'], message: string) => ({ ack: socketError(code, message), accepted: false });
    const p = this.players.get(playerId);
    if (!p) return fail('unauthorized', 'Join the game first');
    if (p.kicked) return fail('kicked', 'The host removed you from this game');
    if (this.state.phase === 'CANCELLED') return fail('session_ended', 'This game has ended');

    const index = this.state.currentIndex;
    if (index < 0 || req.questionIndex > index) return fail('wrong_phase', 'That question is not open');
    if (req.questionIndex < index) return fail('too_late', 'That question has already closed');

    const existing = this.answers.get(playerId);
    if (existing) {
      if (existing.submissionId === req.submissionId) {
        return {
          ack: { ok: true, questionIndex: index, optionIds: [...existing.optionIds], responseMs: existing.responseMs, duplicate: true },
          accepted: false,
        };
      }
      return fail('already_answered', 'You already answered this question');
    }

    const phase = this.state.phase;
    if (phase !== 'QUESTION_OPEN') {
      if (CLOSED_PHASES.includes(phase)) return fail('too_late', "Time's up — this question is closed");
      return fail('wrong_phase', phase === 'PAUSED' ? 'The game is paused' : 'This question is not open yet');
    }

    const now = this.now();
    const q = this.currentQuestion!;
    const deadline = this.state.deadline!;
    const openedAt = this.state.questionOpenedAt!;
    if (now > deadline + ANSWER_GRACE_MS) return fail('too_late', "Time's up — this question is closed");

    const ids = req.optionIds;
    const valid = new Set(q.options.map((o) => o.id));
    if (new Set(ids).size !== ids.length) return fail('invalid', 'Each option can only be chosen once');
    if (!ids.every((id) => valid.has(id))) return fail('invalid', 'That option is not part of this question');
    if (q.type === 'multi' ? ids.length < 1 || ids.length > q.options.length : ids.length !== 1) {
      return fail('invalid', q.type === 'multi' ? 'Choose at least one option' : 'Choose exactly one option');
    }

    const responseMs = Math.max(0, Math.min(now, deadline) - openedAt);
    // Judged and scored now (stored immediately), revealed only at REVEAL. Multi-select earns partial credit.
    const scored = scoreAnswer({
      type: q.type,
      selectedIds: ids,
      correctIds: correctOptionIds(q),
      optionCount: q.options.length,
      basePoints: q.points,
      durationMs: q.durationSec * 1000,
      responseMs,
    });
    const record: AnswerRecord = {
      playerId,
      questionIndex: index,
      optionIds: [...ids],
      submissionId: req.submissionId,
      receivedAt: now,
      responseMs,
      correct: scored.outcome === 'poll' ? null : scored.outcome === 'correct',
      accuracy: scored.outcome === 'poll' ? null : scored.accuracy,
      points: scored.points,
    };
    try {
      insertAnswerRow(this.deps.db, this.id, q.id, record, newId());
    } catch (err) {
      if (isUniqueViolation(err)) return fail('already_answered', 'You already answered this question');
      throw err;
    }
    this.answers.set(playerId, record);
    this.touch();
    const ms = performance.now() - started;
    this.answerStats.count += 1;
    this.answerStats.totalMs += ms;
    this.answerStats.maxMs = Math.max(this.answerStats.maxMs, ms);
    return { ack: { ok: true, questionIndex: index, optionIds: [...ids], responseMs, duplicate: false }, accepted: true };
  }

  /** After acking an accepted answer: update host/display counts, then auto-lock if everyone answered. */
  afterAnswerAccepted(): void {
    this.broadcast('answer_submitted', 'stage');
    this.maybeAutoLock();
  }

  /**
   * Lock early once every connected, non-kicked player has answered (docs §8). A player who
   * dropped less than the reconnect grace ago (page refresh, network blip, server restart) and has
   * not answered yet is still waited for; a re-check is scheduled for when that grace runs out.
   */
  maybeAutoLock(): void {
    if (this.state.phase !== 'QUESTION_OPEN' || this.deps.isClosed()) return;
    const now = this.now();
    const grace = this.deps.reconnectGraceMs();
    let connected = 0;
    let recheckAt = Infinity;
    for (const p of this.activePlayers()) {
      const answered = this.answers.has(p.id);
      if (p.sockets.size > 0) {
        connected++;
        if (!answered) return; // their answer (or disconnect) re-runs this check
      } else if (!answered && p.disconnectedAt !== null && now < p.disconnectedAt + grace) {
        recheckAt = Math.min(recheckAt, p.disconnectedAt + grace);
      }
    }
    if (connected === 0) return; // nobody to wait for: the deadline decides
    if (recheckAt === Infinity) this.lock();
    else this.scheduleAutoLockCheck(recheckAt);
  }

  // -------------------------------------------------------------------------
  // Restart recovery
  // -------------------------------------------------------------------------

  /** Re-arm timers after rehydration from the DB (docs §8 restart resilience). */
  resumeAfterRestore(): void {
    const st = this.state;
    const now = this.now();
    switch (st.phase) {
      case 'COUNTDOWN':
        // Re-run the full countdown so reconnecting players get a fair start.
        st.countdownEndsAt = now + this.deps.config.countdownMs;
        this.persist();
        this.schedule(st.countdownEndsAt, () => this.openQuestion());
        break;
      case 'QUESTION_OPEN':
        if (st.deadline === null || now >= st.deadline + ANSWER_GRACE_MS) this.lock();
        else this.scheduleLock();
        break;
      case 'ANSWER_LOCKED':
        // Scores were committed atomically with ANSWER_LOCKED; only the reveal is pending.
        this.reveal();
        break;
      default:
        break; // LOBBY / REVEAL / LEADERBOARD / PAUSED wait for the host.
    }
  }
}
