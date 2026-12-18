/**
 * GameManager — owns every live GameSession in this process (docs/ARCHITECTURE.md §8).
 *
 *  - createSession(): enforces the live-session caps, allocates a unique 6-digit PIN (retrying on
 *    collision) and a LOBBY session.
 *  - restoreActiveSessions(): rehydrates status='active' sessions after a restart (within the caps).
 *  - Terminal sessions stay in memory briefly (late attaches still get the final view), then are evicted.
 *  - An unref'd interval expires idle sessions.
 *  - Parsed snapshots are shared by every in-memory session of the same snapshot.
 *  - resolveJoinPin(): PIN lookups under the join limits (recently ended PINs are not guesses).
 *  - Each session keeps the theme it was created with (game_sessions.theme), also after a restart.
 *  - Each session caches its HOST's Christmas cast (server/cast/repo.ts) for StageView / JoinLookup;
 *    castChanged() refreshes it and re-broadcasts when the host edits the cast.
 */
import type { AppContext } from '../context.ts';
import { publicOrigin } from '../context.ts';
import { tx } from '../db/db.ts';
import { newId, randomPin, safeEqual, sha256 } from '../lib/crypto.ts';
import { logger } from '../lib/log.ts';
import { PIN_LENGTH } from '../../shared/constants.ts';
import { resolveTheme } from '../../shared/theme.ts';
import type { QuizSnapshot, SocketError, ThemeName } from '../../shared/types.ts';
import { loadCastViews } from '../cast/repo.ts';
import { JoinGuard } from './joinGuard.ts';
import { invalidPlayerToken, RECONNECT_GRACE_MS, socketError, systemClock, type Clock, type GameEmitter, type PlayerState } from './model.ts';
import {
  expireSessionRows,
  expireStaleSessionRows,
  getPlayerTokenHash,
  getSessionRow,
  getSnapshotContent,
  insertSessionRow,
  isUniqueViolation,
  lastLockedIndexFor,
  listActiveSessionRows,
  listRecentlyEndedPins,
  loadAnswers,
  loadPlayers,
  loadScoreEvents,
  rankHistory,
  rowTheme,
  rowToState,
  streakHistory,
  type SessionRow,
} from './repo.ts';
import { GameSession, type SessionDeps } from './session.ts';

export interface GameManagerOptions {
  /** Time source for deadlines and response times (default: Date.now). */
  clock?: Clock;
  /** How long a finished/cancelled session stays in memory before eviction (default 15 s). */
  evictDelayMs?: number;
  /** Idle-expiry sweep interval (default 60 s). */
  sweepIntervalMs?: number;
}

/** Caps that keep one account (or a flood of them) from exhausting memory (docs §5 Sessions). */
export interface SessionLimits {
  /** Live (non-terminal) sessions one host may run at once. */
  perHost: number;
  /** Live sessions across the whole server (also the most that are restored after a restart). */
  global: number;
  /** On restore, never-started LOBBY sessions with no activity for this long are expired. */
  staleLobbyMs: number;
}

export const DEFAULT_SESSION_LIMITS: SessionLimits = { perHost: 5, global: 200, staleLobbyMs: 2 * 3600_000 };

export interface CreateSessionInput {
  quizId: string;
  hostId: string;
  snapshotId: string;
  snapshot: QuizSnapshot;
  /** Public origin for join URLs (from the creating request). */
  origin: string;
  /** Look for everyone in the game (stored in game_sessions.theme). */
  theme: ThemeName;
}

export type CreateSessionResult =
  | { ok: true; session: GameSession; /** Empty lobby that was ended to stay within the per-host cap. */ replaced: GameSession | null }
  | { ok: false; reason: 'host_limit' | 'server_full' | 'pin_unavailable' };

const MAX_PIN_ATTEMPTS = 25;
/** Read-only copies of ENDED sessions kept for late attaches / resumes (they never change). */
const ENDED_CACHE_SIZE = 20;
const ENDED_CACHE_TTL_MS = 5 * 60_000;
/** PINs of games that ended this recently are not PIN guesses when looked up (resolveJoinPin). */
const ENDED_PIN_TTL_MS = 24 * 3600_000;
const ENDED_PIN_MAX = 10_000;

export class GameManager {
  readonly ctx: AppContext;
  /** Mutable so tests can install a controllable clock. */
  clock: Clock;
  /** PIN generator; replaceable in tests to force collisions. */
  pinFactory: () => string = () => randomPin(PIN_LENGTH);
  /** Auto-lock waits this long for an unanswered player who just disconnected (mutable for tests). */
  reconnectGraceMs = RECONNECT_GRACE_MS;
  /** Live-session caps (mutable for tests). */
  limits: SessionLimits = { ...DEFAULT_SESSION_LIMITS };
  /** PIN-guessing / join flood limits shared by GET /api/join/:pin and 'player:join'. */
  readonly joinGuard: JoinGuard;
  readonly evictDelayMs: number;

  private readonly sessions = new Map<string, GameSession>();
  private readonly byPin = new Map<string, GameSession>();
  /** snapshotId -> parsed snapshot, shared while any in-memory session uses it. */
  private readonly snapshots = new Map<string, QuizSnapshot>();
  /** sessionId -> hydrated ended session (LRU by insertion order). */
  private readonly endedCache = new Map<string, { session: GameSession; expiresAt: number }>();
  /** PIN -> when its game ended, oldest first (seeded from the DB on restore). */
  private readonly endedPins = new Map<string, number>();
  private readonly evictTimers = new Set<NodeJS.Timeout>();
  private readonly sweepTimer: NodeJS.Timeout;
  private emitterCache: GameEmitter | null = null;
  private closed = false;

  constructor(ctx: AppContext, options: GameManagerOptions = {}) {
    this.ctx = ctx;
    this.clock = options.clock ?? systemClock;
    this.evictDelayMs = options.evictDelayMs ?? 15_000;
    this.joinGuard = new JoinGuard(() => !ctx.config.disableRateLimit);
    this.sweepTimer = setInterval(() => this.sweepIdle(), options.sweepIntervalMs ?? 60_000);
    this.sweepTimer.unref();
  }

  // -------------------------------------------------------------------------
  // Wiring
  // -------------------------------------------------------------------------

  /** Emits through the '/game' namespace (resolved lazily: io exists before the namespace is registered). */
  private get emitter(): GameEmitter {
    if (!this.emitterCache) {
      const nsp = this.ctx.io.of('/game');
      this.emitterCache = {
        toRoom: (room, event, payload) => {
          nsp.to(room).emit(event, payload);
        },
        disconnectRoom: (room) => {
          nsp.in(room).disconnectSockets(false);
        },
      };
    }
    return this.emitterCache;
  }

  private deps(): SessionDeps {
    return {
      db: this.ctx.db,
      config: this.ctx.config,
      emitter: this.emitter,
      clock: () => this.clock,
      reconnectGraceMs: () => this.reconnectGraceMs,
      onTerminal: (s) => this.onTerminal(s),
      isClosed: () => this.closed,
    };
  }

  isClosed(): boolean {
    return this.closed;
  }

  // -------------------------------------------------------------------------
  // Lookup
  // -------------------------------------------------------------------------

  /** A session held in memory (active, or terminal awaiting eviction). */
  get(sessionId: string): GameSession | undefined {
    return this.sessions.get(sessionId);
  }

  /** The active session using `pin`, if any. */
  getByPin(pin: string): GameSession | undefined {
    const s = this.byPin.get(pin);
    return s && !s.isTerminal() ? s : undefined;
  }

  /**
   * Resolve a PIN for GET /api/join/:pin ('lookup') or 'player:join' ('join') under the join limits
   * (joinGuard.ts, docs §8). `pin` is null when malformed. Unknown and malformed PINs use up the
   * client IP's miss budget; a PIN whose game ended recently does not — at a venue behind one NAT
   * IP, phones reloading the previous game's join page must not lock everyone out of the next one.
   */
  resolveJoinPin(pin: string | null, ip: string, purpose: 'lookup' | 'join'): GameSession | 'not_found' | 'rate_limited' {
    const guard = this.joinGuard;
    if (!guard.mayResolvePin(ip)) return 'rate_limited';
    const session = pin === null ? undefined : this.getByPin(pin);
    if (!session) {
      if (pin === null || !this.endedRecently(pin)) guard.recordMiss(ip);
      return 'not_found';
    }
    const allowed = purpose === 'lookup' ? guard.allowLookupHit(session.id, ip) : guard.allowJoinAttempt(session.id, ip);
    return allowed ? session : 'rate_limited';
  }

  private endedRecently(pin: string): boolean {
    const endedAt = this.endedPins.get(pin);
    return endedAt !== undefined && this.clock.now() - endedAt < ENDED_PIN_TTL_MS;
  }

  private rememberEndedPin(pin: string, endedAt: number): void {
    this.endedPins.delete(pin); // re-insert at the end: the map stays ordered by end time
    this.endedPins.set(pin, endedAt);
    const cutoff = this.clock.now() - ENDED_PIN_TTL_MS;
    for (const [p, at] of this.endedPins) {
      if (this.endedPins.size <= ENDED_PIN_MAX && at >= cutoff) break;
      this.endedPins.delete(p);
    }
  }

  /**
   * In-memory session, or a read-only copy hydrated from the DB for sessions that already ended
   * (so a refreshed host/display/player still gets the final view). Ended copies are cached
   * briefly, so repeated attaches do not re-parse the snapshot and every score event.
   */
  load(sessionId: string): GameSession | undefined {
    const live = this.sessions.get(sessionId) ?? this.cachedEnded(sessionId);
    if (live) return live;
    const row = getSessionRow(this.ctx.db, sessionId);
    if (!row || row.status === 'active') return undefined; // active sessions are always in memory
    const session = this.hydrate(row);
    if (session) this.cacheEnded(session);
    return session ?? undefined;
  }

  /**
   * Session for an (unauthenticated) player:resume. An ended session that is not in memory is only
   * hydrated after the reconnect token checks out against the DB, so bad tokens cost one indexed query.
   */
  loadForResume(sessionId: string, playerId: string, token: string): GameSession | SocketError {
    const live = this.sessions.get(sessionId) ?? this.cachedEnded(sessionId);
    if (live) return live;
    const row = getSessionRow(this.ctx.db, sessionId);
    if (!row || row.status === 'active') return socketError('not_found', 'Game not found');
    const hash = getPlayerTokenHash(this.ctx.db, sessionId, playerId);
    if (!hash || !safeEqual(sha256(token), hash)) return invalidPlayerToken();
    return this.load(sessionId) ?? socketError('not_found', 'Game not found');
  }

  /** Parsed snapshot content: the shared copy when a live session already uses it, else from the DB. */
  snapshot(snapshotId: string): QuizSnapshot | undefined {
    return this.snapshots.get(snapshotId) ?? getSnapshotContent(this.ctx.db, snapshotId);
  }

  /** Number of live (non-terminal) sessions held in memory. */
  activeCount(): number {
    let n = 0;
    for (const s of this.sessions.values()) if (!s.isTerminal()) n++;
    return n;
  }

  /**
   * Theme for a game started without one: config.defaultTheme, with 'auto' resolved on the SERVER's
   * local date (this.clock). The client normally sends the host's own resolved theme instead, so a
   * host's 'auto' follows the host's date, not the server's.
   */
  defaultTheme(): ThemeName {
    return resolveTheme(this.ctx.config.defaultTheme, new Date(this.clock.now()));
  }

  /** Live (non-terminal) sessions hosted by `hostId`. */
  activeForHost(hostId: string): GameSession[] {
    return [...this.sessions.values()].filter((s) => s.hostId === hostId && !s.isTerminal());
  }

  /**
   * In-process notification from the cast API (server/cast/routes.ts): `hostId` saved or reset a cast
   * slot. Every in-memory session of that host (live, awaiting eviction, or a cached ended copy) gets
   * the new cast; live ones push it to their host + display right away, so an open lobby updates.
   */
  castChanged(hostId: string): void {
    if (this.closed) return;
    const mine = new Set<GameSession>();
    for (const s of this.sessions.values()) if (s.hostId === hostId) mine.add(s);
    for (const { session } of this.endedCache.values()) if (session.hostId === hostId) mine.add(session);
    if (mine.size === 0) return;
    const cast = loadCastViews(this.ctx.db, hostId);
    for (const s of mine) {
      try {
        s.setCast(cast);
      } catch (err) {
        // The cast is saved either way; a failed push only delays the update until the next broadcast.
        logger.error('cast_refresh_failed', { sessionId: s.id, err: err instanceof Error ? err.stack : String(err) });
      }
    }
  }

  private cachedEnded(sessionId: string): GameSession | undefined {
    const hit = this.endedCache.get(sessionId);
    if (!hit) return undefined;
    this.endedCache.delete(sessionId);
    if (hit.expiresAt <= this.clock.now()) return undefined;
    this.endedCache.set(sessionId, hit); // most recently used last
    return hit.session;
  }

  private cacheEnded(session: GameSession): void {
    this.endedCache.set(session.id, { session, expiresAt: this.clock.now() + ENDED_CACHE_TTL_MS });
    while (this.endedCache.size > ENDED_CACHE_SIZE) this.endedCache.delete(this.endedCache.keys().next().value!);
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  /**
   * Create a LOBBY session with a unique PIN among active sessions.
   * Caps (this.limits): a host already running `perHost` live sessions may only start another one
   * if one of them is a LOBBY of the SAME quiz that nobody has joined — the oldest such lobby is
   * then ended ('cancelled', it was abandoned for the new one). Otherwise 'host_limit'. Beyond
   * `global` live sessions on the server → 'server_full'.
   */
  createSession(input: CreateSessionInput): CreateSessionResult {
    const mine = this.activeForHost(input.hostId);
    let replace: GameSession | null = null;
    if (mine.length >= this.limits.perHost) {
      replace = mine
        .filter((s) => s.quizId === input.quizId && s.phase === 'LOBBY' && s.activePlayers().length === 0)
        .sort((a, b) => a.createdAt - b.createdAt)[0] ?? null;
      if (!replace) return { ok: false, reason: 'host_limit' };
    } else if (this.activeCount() >= this.limits.global) {
      return { ok: false, reason: 'server_full' };
    }

    const now = this.clock.now();
    const id = newId();
    for (let attempt = 0; attempt < MAX_PIN_ATTEMPTS; attempt++) {
      const pin = this.pinFactory();
      if (this.getByPin(pin)) continue; // fast path; the partial unique index is the real guard
      try {
        insertSessionRow(this.ctx.db, { id, snapshotId: input.snapshotId, quizId: input.quizId, hostId: input.hostId, pin, theme: input.theme, now });
      } catch (err) {
        if (isUniqueViolation(err)) continue;
        throw err;
      }
      const session = new GameSession(
        {
          id,
          quizId: input.quizId,
          hostId: input.hostId,
          pin,
          theme: input.theme,
          cast: loadCastViews(this.ctx.db, input.hostId),
          snapshotId: input.snapshotId,
          snapshot: this.snapshots.get(input.snapshotId) ?? input.snapshot,
          createdAt: now,
          origin: input.origin,
          state: {
            phase: 'LOBBY',
            status: 'active',
            currentIndex: -1,
            countdownEndsAt: null,
            questionOpenedAt: null,
            deadline: null,
            pausedFrom: null,
            pausedRemainingMs: null,
            joinLocked: false,
            startedAt: null,
            endedAt: null,
          },
        },
        this.deps(),
      );
      this.register(session);
      logger.info('session_created', {
        sessionId: id,
        quizId: input.quizId,
        hostId: input.hostId,
        questions: session.totalQuestions,
        theme: input.theme,
        replacedSessionId: replace?.id,
      });
      if (replace) replace.end('cancelled');
      return { ok: true, session, replaced: replace };
    }
    logger.warn('could not allocate a game PIN', { attempts: MAX_PIN_ATTEMPTS });
    return { ok: false, reason: 'pin_unavailable' };
  }

  private register(session: GameSession): void {
    this.sessions.set(session.id, session);
    this.byPin.set(session.pin, session);
    if (!this.snapshots.has(session.snapshotId)) this.snapshots.set(session.snapshotId, session.snapshot);
  }

  private unregister(session: GameSession): void {
    if (this.sessions.get(session.id) !== session) return;
    this.sessions.delete(session.id);
    for (const s of this.sessions.values()) if (s.snapshotId === session.snapshotId) return;
    this.snapshots.delete(session.snapshotId);
  }

  /**
   * Rehydrate non-terminal sessions from the DB after a restart, robust against a flood of rows:
   *  1. one UPDATE expires sessions idle past config.sessionIdleMs and never-started lobbies with no
   *     activity for limits.staleLobbyMs — none of them is hydrated;
   *  2. the rest are hydrated most-recently-active first, at most limits.perHost per host and
   *     limits.global in total;
   *  3. rows that could not be restored (over a cap, snapshot missing, hydration error) are expired
   *     so their PINs are released.
   */
  restoreActiveSessions(): void {
    const db = this.ctx.db;
    const now = this.clock.now();
    const stale = expireStaleSessionRows(db, now, now - this.ctx.config.sessionIdleMs, now - this.limits.staleLobbyMs);
    const perHost = new Map<string, number>();
    const overCap: string[] = [];
    const unrestorable: string[] = [];
    for (const row of listActiveSessionRows(db)) {
      const hostCount = perHost.get(row.host_id) ?? 0;
      if (this.activeCount() >= this.limits.global || hostCount >= this.limits.perHost) {
        overCap.push(row.id);
        continue;
      }
      let session: GameSession | null = null;
      try {
        session = this.hydrate(row);
        if (!session) {
          logger.error('cannot restore session: snapshot missing', { sessionId: row.id });
          unrestorable.push(row.id);
          continue;
        }
        this.register(session);
        perHost.set(row.host_id, hostCount + 1);
        session.resumeAfterRestore();
      } catch (err) {
        logger.error('failed to restore session', { sessionId: row.id, err: err instanceof Error ? err.stack : String(err) });
        if (!session || this.sessions.get(row.id) !== session) unrestorable.push(row.id);
      }
    }
    if (overCap.length || unrestorable.length) tx(db, () => expireSessionRows(db, [...overCap, ...unrestorable], now));
    for (const r of listRecentlyEndedPins(db, now - ENDED_PIN_TTL_MS, ENDED_PIN_MAX)) this.endedPins.set(r.pin, r.ended_at);
    if (stale || overCap.length || unrestorable.length) {
      logger.info('sessions_expired', { reason: 'restore', stale, overCap: overCap.length, unrestorable: unrestorable.length });
    }
    if (this.sessions.size > 0) logger.info('restored game sessions', { count: this.activeCount() });
  }

  /** Build a GameSession (players, scores, rank + streak history, current answers) from DB rows. */
  private hydrate(row: SessionRow): GameSession | null {
    const db = this.ctx.db;
    const snapshot = this.snapshot(row.snapshot_id);
    if (!snapshot) return null;
    const now = this.clock.now();
    const state = rowToState(row);
    const playerRows = loadPlayers(db, row.id);
    const events = loadScoreEvents(db, row.id);
    const lastLockedIndex = lastLockedIndexFor(state, events);
    const { previousRanks, lastPoints } = rankHistory(playerRows, events, lastLockedIndex);
    const streaks = streakHistory(events, (i) => snapshot.questions[i]?.type, lastLockedIndex);
    const players: PlayerState[] = playerRows.map((p) => ({
      id: p.id,
      nickname: p.nickname,
      nicknameKey: p.nickname_key,
      tokenHash: p.reconnect_token_hash,
      score: p.total_score,
      lastRank: p.last_rank,
      previousRank: previousRanks.get(p.id) ?? null,
      lastPoints: lastPoints.get(p.id) ?? 0,
      streak: streaks.get(p.id)?.streak ?? 0,
      bestStreak: streaks.get(p.id)?.bestStreak ?? 0,
      streakLost: streaks.get(p.id)?.streakLost ?? 0,
      kicked: p.kicked === 1,
      joinedAt: p.joined_at,
      sockets: new Set<string>(),
      // Everyone just lost their connection with the restart: auto-lock gives them the reconnect grace.
      disconnectedAt: now,
    }));
    return new GameSession(
      {
        id: row.id,
        quizId: row.quiz_id,
        hostId: row.host_id,
        pin: row.pin,
        theme: rowTheme(row),
        cast: loadCastViews(db, row.host_id),
        snapshotId: row.snapshot_id,
        snapshot,
        createdAt: row.created_at,
        origin: publicOrigin(this.ctx),
        state,
        players,
        answers: state.currentIndex >= 0 ? loadAnswers(db, row.id, state.currentIndex) : [],
        lastLockedIndex,
        lastActivityAt: row.updated_at,
      },
      this.deps(),
    );
  }

  /** Release the PIN immediately, keep the session briefly for late attaches, then evict. */
  private onTerminal(session: GameSession): void {
    if (this.byPin.get(session.pin) === session) this.byPin.delete(session.pin);
    this.rememberEndedPin(session.pin, this.clock.now());
    if (this.closed) return;
    const timer = setTimeout(() => {
      this.evictTimers.delete(timer);
      this.unregister(session);
    }, this.evictDelayMs);
    timer.unref();
    this.evictTimers.add(timer);
  }

  /** Expire sessions with no activity for config.sessionIdleMs. */
  sweepIdle(): void {
    if (this.closed) return;
    const now = this.clock.now();
    for (const s of [...this.sessions.values()]) {
      if (s.isTerminal() || now - s.lastActivityAt <= this.ctx.config.sessionIdleMs) continue;
      try {
        logger.info('expiring idle game session', { sessionId: s.id });
        s.end('expired');
      } catch (err) {
        logger.error('failed to expire session', { sessionId: s.id, err: err instanceof Error ? err.stack : String(err) });
      }
    }
  }

  /** Stop all timers. DB state is left untouched so a restart can restore active sessions. */
  shutdown(): void {
    this.closed = true;
    clearInterval(this.sweepTimer);
    for (const t of this.evictTimers) clearTimeout(t);
    this.evictTimers.clear();
    for (const s of this.sessions.values()) s.clearTimer();
    this.endedCache.clear();
  }
}
