/**
 * Socket.IO server setup + helpers shared by the '/editor' and '/game' namespaces.
 */
import type { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import type { AppConfig } from '../config.ts';
import type { AppContext } from '../context.ts';
import type { DB } from '../db/db.ts';
import { socketOriginAllowed } from '../lib/origin.ts';
import { userFromCookieHeader } from '../auth/session.ts';
import type { PublicUser } from '../../shared/types.ts';

export function createSocketServer(httpServer: HttpServer, config: AppConfig): SocketIOServer {
  return new SocketIOServer(httpServer, {
    maxHttpBufferSize: 64 * 1024,
    pingInterval: 10_000,
    pingTimeout: 8_000,
    serveClient: false,
    // Reject cross-site handshakes (sockets authenticate hosts/editors via cookie).
    allowRequest: (req, cb) => cb(null, socketOriginAllowed(config, req)),
  });
}

/** Signed-in user for a socket (from the session cookie on the handshake), or null. */
export function socketUser(db: DB, socket: Socket): PublicUser | null {
  return userFromCookieHeader(db, socket.handshake.headers.cookie);
}

export const quizRoom = (quizId: string) => `quiz:${quizId}`;

/** Editor-namespace broadcast to everyone editing a quiz. */
export function broadcastToQuiz(ctx: Pick<AppContext, 'io'>, quizId: string, event: string, payload: unknown): void {
  ctx.io.of('/editor').to(quizRoom(quizId)).emit(event, payload);
}

/** Server -> client editor events (payload types in shared/types.ts). */
export const EDITOR_EVENTS = {
  metaUpdated: 'quiz:meta_updated', // QuizMeta
  questionUpserted: 'quiz:question_upserted', // { question: Question, structureRevision: number }
  questionDeleted: 'quiz:question_deleted', // { questionId: string, structureRevision: number }
  orderUpdated: 'quiz:order_updated', // { questionIds: string[], structureRevision: number }
  published: 'quiz:published', // { version: number, publishedAt: number }
  presence: 'editor:presence', // EditorPresence[]
  accessRevoked: 'editor:access_revoked', // { quizId: string }
} as const;
