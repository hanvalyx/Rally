/**
 * Live-game client for the '/game' Socket.IO namespace (docs/ARCHITECTURE.md §8).
 *
 *   const game = useGameConnection<HostView>({
 *     onConnect: (emit) => emit.hostAttach(sessionId).then(handleAttach),
 *   });
 *   game.view          // latest role-specific view (render purely from this)
 *   game.clockOffsetMs // pass to TimerRing / CountdownSplash
 *   game.status        // 'online' | 'connecting' | 'reconnecting' | 'unreachable' | 'offline'
 *
 * - `onConnect` runs on the first connect AND every reconnect, so attach/resume is
 *   always re-sent (the server never replays missed events; it sends a fresh snapshot).
 * - After repeated connection failures (or ~10 s without a connection) the status turns
 *   'unreachable' so pages can say "Can't reach the game server" with a Try again button
 *   instead of spinning forever. socket.io keeps retrying in the background meanwhile.
 * - Emit helpers never throw: they resolve to the server ack or to a client-side error
 *   (`offline` when the socket is down, `timeout` when no ack arrived). They also refuse
 *   to emit while disconnected so a non-idempotent host action is never buffered and
 *   replayed later by socket.io's offline queue.
 * - The clock offset uses the min-latency sample over a sliding window (see ClockOffsetEstimator).
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import type {
  AnswerAck,
  AnswerSubmitRequest,
  GameEventName,
  GameView,
  PlayerJoinOk,
  PlayerJoinRequest,
  PlayerResumeRequest,
  SessionStateMessage,
  SocketErrorCode,
} from '../../../shared/types.ts';
import type { GameAction } from '../../../shared/machine.ts';
import { connectNamespace, emitWithAck } from './socket.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Same union as game-ui's ConnectionStatus (structurally compatible).
 * 'unreachable' = still not connected after repeated attempts (server down, or the network
 * blocks it); socket.io keeps retrying, and `retry()` tries again right away.
 */
export type GameConnectionStatus = 'online' | 'connecting' | 'reconnecting' | 'unreachable' | 'offline';

/** Actions a host can send with host:action. */
export type HostAction = Exclude<GameAction, 'countdown_elapsed' | 'reveal'>;

/** Server SocketError, or a client-side failure (no connection / no ack in time). */
export interface GameClientError {
  ok: false;
  code: SocketErrorCode | 'offline' | 'timeout';
  message: string;
}

export type GameAck<T> = T | GameClientError;

export type OkAck = { ok: true };
export type ResumeOk = { ok: true; sessionId: string; playerId: string };

export interface GameEmitters {
  hostAttach(sessionId: string): Promise<GameAck<OkAck>>;
  hostAction(sessionId: string, action: HostAction): Promise<GameAck<OkAck>>;
  hostKick(sessionId: string, playerId: string): Promise<GameAck<OkAck>>;
  hostLockJoin(sessionId: string, locked: boolean): Promise<GameAck<OkAck>>;
  displayAttach(sessionId: string): Promise<GameAck<OkAck>>;
  playerJoin(req: PlayerJoinRequest): Promise<GameAck<PlayerJoinOk>>;
  playerResume(req: PlayerResumeRequest): Promise<GameAck<ResumeOk>>;
  playerAnswer(req: AnswerSubmitRequest): Promise<GameAck<AnswerAck>>;
}

export interface UseGameConnectionOptions {
  /** Connect only while true (default true). Turning it off disconnects. */
  enabled?: boolean;
  /**
   * Called on every (re)connect with the emit helpers. Use it to send host:attach,
   * display:attach or player:resume. The latest callback is always used.
   */
  onConnect?: (emit: GameEmitters, info: { reconnect: boolean }) => void;
  /** The server removed this player ('kicked' event). The socket will not reconnect. */
  onKicked?: (message: string) => void;
}

export interface GameConnection<V extends GameView> {
  socket: Socket | null;
  status: GameConnectionStatus;
  /** Latest session_state message, or null before the first one. */
  state: SessionStateMessage<V> | null;
  view: V | null;
  lastEvent: GameEventName | null;
  /** serverNow − Date.now(), smoothed. Pass to timers as clockOffsetMs. */
  clockOffsetMs: number;
  /** Message from a 'kicked' event, if any. */
  kicked: string | null;
  emit: GameEmitters;
  /** Reconnect immediately (skips the backoff), e.g. from a "Try again" button. */
  retry(): void;
  /** Forget the current view (e.g. when a resume fails and the page goes back to joining). */
  clearState(): void;
}

// ---------------------------------------------------------------------------
// Helpers (exported for reuse/testing)
// ---------------------------------------------------------------------------

export function isAckError<T>(ack: GameAck<T>): ack is GameClientError {
  return typeof ack === 'object' && ack !== null && (ack as { ok?: unknown }).ok === false;
}

/**
 * Estimates serverClock − localClock from one-way samples.
 *
 * Each sample `serverNow − receivedAt` equals the true offset minus that message's
 * network latency, so it can only UNDER-estimate the offset. The largest sample in a
 * recent window is therefore the min-latency (most accurate) one. The window is bounded
 * by count and age so a local clock change is picked up within a few messages. Small
 * changes are eased in to avoid visible timer jumps; large ones (> 1 s) snap.
 */
export class ClockOffsetEstimator {
  private samples: { value: number; at: number }[] = [];
  private current: number | null = null;
  private readonly maxSamples: number;
  private readonly maxAgeMs: number;

  constructor(maxSamples = 10, maxAgeMs = 90_000) {
    this.maxSamples = maxSamples;
    this.maxAgeMs = maxAgeMs;
  }

  /** Add a sample; returns the updated offset estimate (ms). */
  add(serverNow: number, receivedAt: number = Date.now()): number {
    this.samples.push({ value: serverNow - receivedAt, at: receivedAt });
    // Keep the newest sample always; drop old/excess ones.
    this.samples = this.samples.filter((s, i, arr) => i === arr.length - 1 || receivedAt - s.at <= this.maxAgeMs).slice(-this.maxSamples);
    const best = Math.max(...this.samples.map((s) => s.value));
    if (this.current === null || Math.abs(best - this.current) > 1000) this.current = best;
    else this.current = this.current + (best - this.current) * 0.5;
    return Math.round(this.current);
  }

  reset(): void {
    this.samples = [];
    this.current = null;
  }
}

/** A client id accepted by CLIENT_ID_RE (works on plain-http LAN origins too). */
export { newClientId } from '../../../shared/ids.ts';

/** Failed connection attempts in a row before the link counts as unreachable. */
export const UNREACHABLE_AFTER_FAILURES = 3;
/** …or this long without a connection (covers attempts that hang until their timeout). */
export const UNREACHABLE_AFTER_MS = 10_000;

/** Socket link state, driven by socket events (pure, so it can be unit-tested). */
export interface LinkState {
  phase: 'connecting' | 'connected' | 'reconnecting';
  /** connect_error events since the last successful connect / retry. */
  failures: number;
  unreachable: boolean;
}

export type LinkEvent =
  | { type: 'start' }
  | { type: 'connect' }
  | { type: 'disconnect' }
  | { type: 'connect_error' }
  /** UNREACHABLE_AFTER_MS passed without a connection. */
  | { type: 'stalled' }
  /** Manual "Try again". */
  | { type: 'retry' };

export const INITIAL_LINK: LinkState = { phase: 'connecting', failures: 0, unreachable: false };

export function linkReducer(state: LinkState, event: LinkEvent): LinkState {
  switch (event.type) {
    case 'start':
      return INITIAL_LINK;
    case 'connect':
      return { phase: 'connected', failures: 0, unreachable: false };
    case 'disconnect':
      return { phase: 'reconnecting', failures: 0, unreachable: false };
    case 'connect_error': {
      const failures = state.failures + 1;
      return {
        phase: state.phase === 'connected' ? 'reconnecting' : state.phase,
        failures,
        unreachable: state.unreachable || failures >= UNREACHABLE_AFTER_FAILURES,
      };
    }
    case 'stalled':
      return state.phase === 'connected' ? state : { ...state, unreachable: true };
    case 'retry':
      return state.phase === 'connected' ? state : { ...state, failures: 0, unreachable: false };
    default:
      return state;
  }
}

/** Combine the link state with the browser's online flag. */
export function connectionStatus(link: LinkState, browserIsOnline: boolean): GameConnectionStatus {
  if (!browserIsOnline) return 'offline';
  if (link.phase === 'connected') return 'online';
  if (link.unreachable) return 'unreachable';
  return link.phase;
}

/** Friendly copy for client-side failures. */
const OFFLINE_MESSAGE = 'Not connected — reconnecting…';

async function ackEmit<T>(socket: Socket | null, event: string, payload: unknown, timeoutMs = 8000): Promise<GameAck<T>> {
  if (!socket || !socket.connected) return { ok: false, code: 'offline', message: OFFLINE_MESSAGE };
  try {
    const res = await emitWithAck<GameAck<T>>(socket, event, payload, timeoutMs);
    if (res === undefined || res === null) return { ok: false, code: 'internal', message: 'Unexpected response from the server' };
    return res;
  } catch (err) {
    return { ok: false, code: 'timeout', message: err instanceof Error ? err.message : 'The server did not respond in time' };
  }
}

function browserOnline(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useGameConnection<V extends GameView = GameView>(options: UseGameConnectionOptions = {}): GameConnection<V> {
  const { enabled = true } = options;
  const [socket, setSocket] = useState<Socket | null>(null);
  const [link, dispatchLink] = useReducer(linkReducer, INITIAL_LINK);
  const [online, setOnline] = useState(browserOnline);
  const [state, setState] = useState<SessionStateMessage<V> | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [kicked, setKicked] = useState<string | null>(null);

  const socketRef = useRef<Socket | null>(null);
  const optionsRef = useRef(options);
  // Keep the latest callbacks without re-subscribing (layout effect: updated before any socket event can fire).
  useLayoutEffect(() => {
    optionsRef.current = options;
  });
  const estimatorRef = useRef(new ClockOffsetEstimator());
  const kickedRef = useRef(false);
  // (Re)armed whenever we start waiting for a connection; fires 'stalled' if none arrives.
  const stallTimerRef = useRef<number | undefined>(undefined);
  const armStallTimer = useCallback(() => {
    window.clearTimeout(stallTimerRef.current);
    stallTimerRef.current = window.setTimeout(() => dispatchLink({ type: 'stalled' }), UNREACHABLE_AFTER_MS);
  }, []);
  const clearStallTimer = useCallback(() => {
    window.clearTimeout(stallTimerRef.current);
    stallTimerRef.current = undefined;
  }, []);

  // Typed emitters read the live socket from a ref, so their identity never changes.
  const emit = useMemo<GameEmitters>(() => {
    const s = () => socketRef.current;
    return {
      hostAttach: (sessionId) => ackEmit<OkAck>(s(), 'host:attach', { sessionId }),
      hostAction: (sessionId, action) => ackEmit<OkAck>(s(), 'host:action', { sessionId, action }),
      hostKick: (sessionId, playerId) => ackEmit<OkAck>(s(), 'host:kick', { sessionId, playerId }),
      hostLockJoin: (sessionId, locked) => ackEmit<OkAck>(s(), 'host:lock_join', { sessionId, locked }),
      displayAttach: (sessionId) => ackEmit<OkAck>(s(), 'display:attach', { sessionId }),
      playerJoin: (req) => ackEmit<PlayerJoinOk>(s(), 'player:join', req),
      playerResume: (req) => ackEmit<ResumeOk>(s(), 'player:resume', req),
      playerAnswer: (req) => ackEmit<AnswerAck>(s(), 'player:answer', req),
    };
  }, []);

  // Browser online/offline flag.
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const sock = connectNamespace('/game');
    socketRef.current = sock;
    kickedRef.current = false;
    estimatorRef.current.reset();
    setSocket(sock);
    dispatchLink({ type: 'start' });
    armStallTimer();
    let connectedBefore = false;

    const onConnect = () => {
      clearStallTimer();
      dispatchLink({ type: 'connect' });
      const reconnect = connectedBefore;
      connectedBefore = true;
      try {
        optionsRef.current.onConnect?.(emit, { reconnect });
      } catch (err) {
        console.error('game onConnect handler failed', err);
      }
    };
    const onDisconnect = (reason: Socket.DisconnectReason) => {
      if (reason === 'io client disconnect') return; // our own teardown/retry
      dispatchLink({ type: 'disconnect' });
      if (kickedRef.current) return; // removed by the host: the link ends here
      armStallTimer();
      // A server-side disconnect is not retried automatically by socket.io. Only a kick
      // should end the link for good; anything else (e.g. a restart) reconnects.
      if (reason === 'io server disconnect') sock.connect();
    };
    const onConnectError = () => dispatchLink({ type: 'connect_error' });
    const onState = (msg: SessionStateMessage<V>) => {
      if (!msg || typeof msg !== 'object' || !msg.view) return;
      if (typeof msg.serverNow === 'number') {
        const next = estimatorRef.current.add(msg.serverNow);
        setClockOffsetMs((prev) => (Math.abs(prev - next) >= 5 ? next : prev));
      }
      setState(msg);
    };
    const onKicked = (payload: { message?: string } | undefined) => {
      kickedRef.current = true;
      const message = payload?.message || 'The host removed you from this game';
      setKicked(message);
      optionsRef.current.onKicked?.(message);
    };

    sock.on('connect', onConnect);
    sock.on('disconnect', onDisconnect);
    sock.on('connect_error', onConnectError);
    sock.on('session_state', onState);
    sock.on('kicked', onKicked);

    return () => {
      sock.off('connect', onConnect);
      sock.off('disconnect', onDisconnect);
      sock.off('connect_error', onConnectError);
      sock.off('session_state', onState);
      sock.off('kicked', onKicked);
      clearStallTimer();
      sock.disconnect();
      if (socketRef.current === sock) socketRef.current = null;
      setSocket(null);
    };
  }, [enabled, emit, armStallTimer, clearStallTimer]);

  const retry = useCallback(() => {
    const sock = socketRef.current;
    if (!sock || sock.connected || kickedRef.current) return;
    // Back to "connecting…" for a fresh round of attempts.
    dispatchLink({ type: 'retry' });
    armStallTimer();
    // Closing and reopening the manager skips the exponential backoff wait.
    sock.disconnect();
    sock.connect();
  }, [armStallTimer]);

  const clearState = useCallback(() => setState(null), []);

  const status = connectionStatus(link, online);

  return {
    socket,
    status,
    state,
    view: state?.view ?? null,
    lastEvent: state?.event ?? null,
    clockOffsetMs,
    kicked,
    emit,
    retry,
    clearState,
  };
}
