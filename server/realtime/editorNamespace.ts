/**
 * '/editor' Socket.IO namespace: fan-out of quiz changes + presence (docs/ARCHITECTURE.md §7).
 * Mutations go over HTTP; routes call broadcastToQuiz() and the revoke helpers below.
 *
 * Rooms: quiz:<quizId> (everyone editing that quiz) and user:<userId> (all of a user's tabs).
 * Presence is held in memory per namespace instance and deduplicated per user (several tabs
 * of the same person show once, with the most recently focused question).
 */
import type { Namespace, Socket } from 'socket.io';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { getQuizRole } from '../quizzes/permissions.ts';
import { createRateLimiter } from '../lib/rateLimit.ts';
import { logger } from '../lib/log.ts';
import { CLIENT_ID_RE } from '../../shared/constants.ts';
import type { EditorPresence, PublicUser, SocketError, SocketErrorCode } from '../../shared/types.ts';
import { EDITOR_EVENTS, quizRoom, socketUser } from './io.ts';

export const EDITOR_NAMESPACE = '/editor';
export const userRoom = (userId: string) => `user:${userId}`;

/** Per-socket event budget (docs §4: 30 events/sec per socket, excess dropped). */
const SOCKET_EVENT_LIMIT = { windowMs: 1000, max: 30 };

interface PresenceEntry {
  userId: string;
  displayName: string;
  questionId: string | null;
  joinedAt: number;
  focusedAt: number;
}

/** quizId -> socketId -> entry */
type PresenceStore = Map<string, Map<string, PresenceEntry>>;

interface EditorSocketData {
  user: PublicUser | null;
  quizzes: Set<string>;
}

const stores = new WeakMap<Namespace, PresenceStore>();

function storeFor(nsp: Namespace): PresenceStore {
  let store = stores.get(nsp);
  if (!store) stores.set(nsp, (store = new Map()));
  return store;
}

function socketData(socket: Socket): EditorSocketData {
  return socket.data as EditorSocketData;
}

/** Deduplicated presence list for a quiz (one entry per user, ordered by first join). */
export function presenceFor(nsp: Namespace, quizId: string): EditorPresence[] {
  const entries = storeFor(nsp).get(quizId);
  if (!entries) return [];
  const byUser = new Map<string, PresenceEntry & { firstJoin: number }>();
  for (const e of entries.values()) {
    const prev = byUser.get(e.userId);
    if (!prev) byUser.set(e.userId, { ...e, firstJoin: e.joinedAt });
    else {
      const firstJoin = Math.min(prev.firstJoin, e.joinedAt);
      byUser.set(e.userId, e.focusedAt >= prev.focusedAt ? { ...e, firstJoin } : { ...prev, firstJoin });
    }
  }
  return [...byUser.values()]
    .sort((a, b) => a.firstJoin - b.firstJoin)
    .map((e) => ({ userId: e.userId, displayName: e.displayName, questionId: e.questionId }));
}

function broadcastPresence(nsp: Namespace, quizId: string): void {
  nsp.to(quizRoom(quizId)).emit(EDITOR_EVENTS.presence, presenceFor(nsp, quizId));
}

/** Remove one socket from a quiz room + presence. Returns true if it was present. */
function detach(nsp: Namespace, socket: Socket, quizId: string): boolean {
  socket.leave(quizRoom(quizId));
  socketData(socket).quizzes?.delete(quizId);
  const entries = storeFor(nsp).get(quizId);
  if (!entries?.delete(socket.id)) return false;
  if (entries.size === 0) storeFor(nsp).delete(quizId);
  return true;
}

/**
 * A user lost access to a quiz (removed / left): notify all of their editor tabs, pull their
 * sockets out of the quiz room and presence, and refresh presence for the remaining editors.
 */
export function revokeEditorAccess(ctx: Pick<AppContext, 'io'>, quizId: string, userId: string): void {
  const nsp = ctx.io.of(EDITOR_NAMESPACE);
  nsp.to(userRoom(userId)).emit(EDITOR_EVENTS.accessRevoked, { quizId });
  let changed = false;
  const entries = storeFor(nsp).get(quizId);
  for (const [socketId, entry] of [...(entries?.entries() ?? [])]) {
    if (entry.userId !== userId) continue;
    const socket = nsp.sockets.get(socketId);
    if (socket) changed = detach(nsp, socket, quizId) || changed;
    else changed = entries!.delete(socketId) || changed;
  }
  // Belt and braces: any socket of that user still in the room (e.g. mid-join) leaves too.
  nsp.in(userRoom(userId)).socketsLeave(quizRoom(quizId));
  if (changed) broadcastPresence(nsp, quizId);
}

/** The quiz is gone (soft-deleted): everyone editing it is notified and removed. */
export function closeQuizForEditors(ctx: Pick<AppContext, 'io'>, quizId: string): void {
  const nsp = ctx.io.of(EDITOR_NAMESPACE);
  nsp.to(quizRoom(quizId)).emit(EDITOR_EVENTS.accessRevoked, { quizId });
  for (const socketId of [...(storeFor(nsp).get(quizId)?.keys() ?? [])]) {
    const socket = nsp.sockets.get(socketId);
    if (socket) detach(nsp, socket, quizId);
  }
  storeFor(nsp).delete(quizId);
  nsp.in(quizRoom(quizId)).socketsLeave(quizRoom(quizId));
}

// ---------------------------------------------------------------------------
// Connection handling
// ---------------------------------------------------------------------------

const joinSchema = z.object({ quizId: z.string().min(1).max(64) });
const focusSchema = z.object({
  quizId: z.string().min(1).max(64),
  questionId: z.string().regex(CLIENT_ID_RE).nullable(),
});

type Ack = (res: unknown) => void;

function err(code: SocketErrorCode, message: string): SocketError {
  return { ok: false, code, message };
}

export function registerEditorNamespace(ctx: AppContext): void {
  const nsp = ctx.io.of(EDITOR_NAMESPACE);
  const limiter = createRateLimiter(SOCKET_EVENT_LIMIT);

  // Socket.IO emits 'connection' (and every inbound event) from process.nextTick, so anything
  // thrown here would be an uncaughtException that takes down the whole process. Never let it.
  nsp.on('connection', (socket) => {
    try {
      setupConnection(socket);
    } catch (e) {
      logger.error('editor socket connection failed', { err: e instanceof Error ? e.stack : String(e) });
      socket.disconnect(true);
    }
  });

  function setupConnection(socket: Socket): void {
    const user = socketUser(ctx.db, socket);
    const data = socketData(socket);
    data.user = user;
    data.quizzes = new Set();
    if (user) socket.join(userRoom(user.id));

    /** Wrap a handler: optional ack, rate limit, auth requirement and error safety. */
    const on = (event: string, handler: (user: PublicUser, payload: unknown) => unknown) => {
      socket.on(event, (payload: unknown, maybeAck?: unknown) => {
        const ack: Ack = typeof maybeAck === 'function' ? (maybeAck as Ack) : () => undefined;
        try {
          if (!limiter.hit(socket.id)) return ack(err('rate_limited', 'Too many events, slow down'));
          if (!data.user) return ack(err('unauthorized', 'Please sign in'));
          ack(handler(data.user, payload));
        } catch (e) {
          logger.error('editor socket handler failed', { event, err: e instanceof Error ? e.stack : String(e) });
          ack(err('internal', 'Something went wrong'));
        }
      });
    };

    on('editor:join', (u, payload) => {
      const parsed = joinSchema.safeParse(payload);
      if (!parsed.success) return err('invalid', 'Invalid payload');
      const { quizId } = parsed.data;
      if (!getQuizRole(ctx.db, u.id, quizId)) return err('not_found', 'Quiz not found');

      socket.join([quizRoom(quizId), userRoom(u.id)]);
      data.quizzes.add(quizId);
      const store = storeFor(nsp);
      let entries = store.get(quizId);
      if (!entries) store.set(quizId, (entries = new Map()));
      const now = Date.now();
      const existing = entries.get(socket.id);
      entries.set(socket.id, {
        userId: u.id,
        displayName: u.displayName,
        questionId: existing?.questionId ?? null,
        joinedAt: existing?.joinedAt ?? now,
        focusedAt: existing?.focusedAt ?? now,
      });
      broadcastPresence(nsp, quizId);
      return { ok: true, presence: presenceFor(nsp, quizId) };
    });

    on('editor:focus', (u, payload) => {
      const parsed = focusSchema.safeParse(payload);
      if (!parsed.success) return err('invalid', 'Invalid payload');
      const { quizId, questionId } = parsed.data;
      const entry = storeFor(nsp).get(quizId)?.get(socket.id);
      if (!entry) return err('not_found', 'Join the quiz first');
      // Cheap re-check so collaborators removed via another path drop out promptly.
      if (!getQuizRole(ctx.db, u.id, quizId)) {
        detach(nsp, socket, quizId);
        socket.emit(EDITOR_EVENTS.accessRevoked, { quizId });
        broadcastPresence(nsp, quizId);
        return err('not_found', 'Quiz not found');
      }
      if (entry.questionId !== questionId) {
        entry.questionId = questionId;
        entry.focusedAt = Date.now();
        broadcastPresence(nsp, quizId);
      }
      return { ok: true };
    });

    on('editor:leave', (_u, payload) => {
      const parsed = joinSchema.safeParse(payload);
      if (!parsed.success) return err('invalid', 'Invalid payload');
      if (detach(nsp, socket, parsed.data.quizId)) broadcastPresence(nsp, parsed.data.quizId);
      return { ok: true };
    });

    socket.on('disconnect', () => {
      try {
        for (const quizId of [...data.quizzes]) {
          if (detach(nsp, socket, quizId)) broadcastPresence(nsp, quizId);
        }
      } catch (e) {
        logger.error('editor socket disconnect failed', { err: e instanceof Error ? e.stack : String(e) });
      } finally {
        limiter.reset(socket.id);
      }
    });
  }
}
