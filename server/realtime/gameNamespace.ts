/**
 * '/game' Socket.IO namespace (docs/ARCHITECTURE.md §8 socket protocol).
 *
 * Every client event carries an ack and is answered with a SocketAck shape. State is pushed as
 * 'session_state' (SessionStateMessage) AFTER the ack. Hosts authenticate per event via the
 * session cookie (cookie user must equal game_sessions.host_id); players via join/resume tokens;
 * displays need only the (unguessable) session id.
 */
import type { Socket } from 'socket.io';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { publicOrigin } from '../context.ts';
import { logger } from '../lib/log.ts';
import { createRateLimiter, ipFromHeaders } from '../lib/rateLimit.ts';
import { socketUser } from './io.ts';
import { getSessionRow } from '../game/repo.ts';
import { forwardedClientIp } from '../game/joinGuard.ts';
import { isSocketError, rooms, socketError } from '../game/model.ts';
import type { GameSession, HostAction } from '../game/session.ts';
import { answerSubmitSchema, clientIdSchema, playerJoinSchema, playerResumeSchema } from '../../shared/validation.ts';
import type { SocketError } from '../../shared/types.ts';

const HOST_ACTION_VALUES = ['start', 'close', 'show_leaderboard', 'next', 'finish', 'pause', 'resume', 'cancel'] as const;

const sessionRefSchema = z.object({ sessionId: clientIdSchema });
const hostActionSchema = z.object({ sessionId: clientIdSchema, action: z.enum(HOST_ACTION_VALUES) });
const hostKickSchema = z.object({ sessionId: clientIdSchema, playerId: clientIdSchema });
const hostLockSchema = z.object({ sessionId: clientIdSchema, locked: z.boolean() });
/** `joinId`: optional client UUID per nickname attempt; re-sending it after a lost ack is idempotent. */
const joinSchema = playerJoinSchema.extend({ joinId: clientIdSchema.optional() });

/** Per-socket binding stored on socket.data. */
interface GameSocketData {
  player?: { sessionId: string; playerId: string };
}

type Reply = (response: unknown) => void;

/** Socket events: 30/sec per socket (excess dropped). Join limits live in GameManager.joinGuard (docs §8). */
const EVENT_LIMIT = { windowMs: 1_000, max: 30 };

export function registerGameNamespace(ctx: AppContext): void {
  const nsp = ctx.io.of('/game');
  const games = ctx.games;
  const joinGuard = games.joinGuard;
  const eventLimiter = createRateLimiter(EVENT_LIMIT);

  const invalid = (err: z.ZodError): SocketError => socketError('invalid', err.issues[0]?.message ?? 'Invalid request');
  const tooManyJoins = (): SocketError => socketError('rate_limited', 'Too many join attempts — wait a minute and try again');

  /** Real client IP of a socket: CLIENT_IP_HEADER when configured, else config.trustProxy exactly like Express's req.ip. */
  const socketIp = (socket: Socket): string =>
    ipFromHeaders(
      socket.handshake.headers,
      forwardedClientIp(socket.handshake.headers['x-forwarded-for'], socket.handshake.address, ctx.config.trustProxy),
    );

  /** Live session, or the right error for a missing / ended one. */
  function liveSession(sessionId: string): GameSession | SocketError {
    const s = games.get(sessionId);
    if (s) return s;
    const row = getSessionRow(ctx.db, sessionId);
    if (row && row.status !== 'active') return socketError('session_ended', 'This game has ended');
    return socketError('not_found', 'Game not found');
  }

  /** Session controlled by the socket's signed-in user. */
  function hostSession(socket: Socket, sessionId: string, allowEnded = false): GameSession | SocketError {
    const user = socketUser(ctx.db, socket);
    if (!user) return socketError('unauthorized', 'Sign in to host this game');
    const session = allowEnded ? games.load(sessionId) : liveSession(sessionId);
    if (!session) return socketError('not_found', 'Game not found');
    if (isSocketError(session)) return session;
    if (session.hostId !== user.id) return socketError('forbidden', 'Only the host of this game can control it');
    return session;
  }

  nsp.on('connection', (socket) => {
    const data = socket.data as GameSocketData;

    // Cap events per socket; excess events are dropped (acked with rate_limited when possible).
    socket.use((packet, next) => {
      if (eventLimiter.hit(socket.id)) return next();
      const ack = packet[packet.length - 1];
      if (typeof ack === 'function') ack(socketError('rate_limited', 'Too many requests — slow down'));
    });

    /** Register an acked handler with uniform error handling. Events without an ack are ignored. */
    const on = (event: string, handler: (payload: unknown, reply: Reply) => void) => {
      socket.on(event, (payload: unknown, ack: unknown) => {
        if (typeof ack !== 'function') return;
        let replied = false;
        const reply: Reply = (res) => {
          if (replied) return;
          replied = true;
          (ack as Reply)(res);
        };
        try {
          handler(payload, reply);
        } catch (err) {
          logger.error('game socket handler failed', { event, err: err instanceof Error ? err.stack : String(err) });
          reply(socketError('internal', 'Something went wrong'));
        }
      });
    };

    /** Unbind this socket from its current player (if any). */
    const unbindPlayer = () => {
      const bound = data.player;
      if (!bound) return;
      data.player = undefined;
      void socket.leave(rooms.player(bound.playerId));
      void socket.leave(rooms.players(bound.sessionId));
      games.get(bound.sessionId)?.detachSocket(bound.playerId, socket.id);
    };

    const bindPlayer = (session: GameSession, playerId: string) => {
      data.player = { sessionId: session.id, playerId };
      void socket.join([rooms.players(session.id), rooms.player(playerId)]);
    };

    // ---------------------------------------------------------------- host

    on('host:attach', (payload, reply) => {
      const parsed = sessionRefSchema.safeParse(payload);
      if (!parsed.success) return reply(invalid(parsed.error));
      const session = hostSession(socket, parsed.data.sessionId, true);
      if (isSocketError(session)) return reply(session);
      session.origin = publicOrigin(ctx, { headers: socket.handshake.headers, secure: socket.handshake.secure });
      void socket.join(rooms.host(session.id));
      session.touch();
      reply({ ok: true });
      session.sendState(socket.id, 'host', 'session_reconnected');
    });

    on('host:action', (payload, reply) => {
      const parsed = hostActionSchema.safeParse(payload);
      if (!parsed.success) return reply(invalid(parsed.error));
      const session = hostSession(socket, parsed.data.sessionId);
      if (isSocketError(session)) return reply(session);
      const action: HostAction = parsed.data.action;
      const error = session.checkHostAction(action);
      if (error) return reply(error);
      reply({ ok: true });
      session.applyHostAction(action);
    });

    on('host:kick', (payload, reply) => {
      const parsed = hostKickSchema.safeParse(payload);
      if (!parsed.success) return reply(invalid(parsed.error));
      const session = hostSession(socket, parsed.data.sessionId);
      if (isSocketError(session)) return reply(session);
      const error = session.kick(parsed.data.playerId);
      reply(error ?? { ok: true });
    });

    on('host:lock_join', (payload, reply) => {
      const parsed = hostLockSchema.safeParse(payload);
      if (!parsed.success) return reply(invalid(parsed.error));
      const session = hostSession(socket, parsed.data.sessionId);
      if (isSocketError(session)) return reply(session);
      if (session.isTerminal()) return reply(socketError('session_ended', 'This game has ended'));
      session.setJoinLocked(parsed.data.locked);
      reply({ ok: true });
      session.broadcast('roster_updated', 'stage');
    });

    // ---------------------------------------------------------------- display

    on('display:attach', (payload, reply) => {
      const parsed = sessionRefSchema.safeParse(payload);
      if (!parsed.success) return reply(invalid(parsed.error));
      const session = games.load(parsed.data.sessionId);
      if (!session) return reply(socketError('not_found', 'Game not found'));
      void socket.join(rooms.display(session.id));
      reply({ ok: true });
      session.sendState(socket.id, 'display', 'session_reconnected');
    });

    // ---------------------------------------------------------------- players

    on('player:join', (payload, reply) => {
      /** Every refusal is logged by code (no nickname / IP); rate-limit trips are logged by the guard. */
      const reject = (err: SocketError, sessionId?: string) => {
        logger.info('join_rejected', { code: err.code, sessionId });
        reply(err);
      };
      if (!joinGuard.allowSocketAttempt(socket.id)) return reply(tooManyJoins());
      const parsed = joinSchema.safeParse(payload);
      if (!parsed.success) return reject(invalid(parsed.error));
      // Strict budget per IP for unknown PINs (guessing); generous per session + IP for a live one,
      // since a whole office behind one NAT must be able to join.
      const session = games.resolveJoinPin(parsed.data.pin, socketIp(socket), 'join');
      if (session === 'rate_limited') return reply(tooManyJoins());
      if (session === 'not_found') return reject(socketError('not_found', 'No game is running with that PIN'));
      unbindPlayer();
      const result = session.join(parsed.data.nickname, socket.id, parsed.data.joinId);
      if (isSocketError(result)) return reject(result, session.id);
      bindPlayer(session, result.playerId);
      reply(result);
      session.broadcast('player_joined');
    });

    on('player:resume', (payload, reply) => {
      const parsed = playerResumeSchema.safeParse(payload);
      if (!parsed.success) return reply(invalid(parsed.error));
      const { sessionId, playerId, reconnectToken } = parsed.data;
      // Ended sessions are only hydrated from the DB once the token checks out.
      const session = games.loadForResume(sessionId, playerId, reconnectToken);
      if (isSocketError(session)) return reply(session);
      if (data.player && (data.player.sessionId !== sessionId || data.player.playerId !== playerId)) unbindPlayer();
      const result = session.resumePlayer(playerId, reconnectToken, socket.id);
      if (isSocketError(result)) return reply(result);
      bindPlayer(session, playerId);
      reply({ ok: true, sessionId, playerId });
      session.sendState(socket.id, 'player', 'session_reconnected', playerId);
      if (result.wasOffline && !session.isTerminal()) session.broadcast('roster_updated', 'stage');
    });

    on('player:answer', (payload, reply) => {
      const parsed = answerSubmitSchema.safeParse(payload);
      if (!parsed.success) return reply(invalid(parsed.error));
      const bound = data.player;
      if (!bound || bound.sessionId !== parsed.data.sessionId) return reply(socketError('unauthorized', 'Join the game first'));
      const session = liveSession(bound.sessionId);
      if (isSocketError(session)) return reply(session);
      const { ack, accepted } = session.submitAnswer(bound.playerId, parsed.data);
      reply(ack);
      if (accepted) session.afterAnswerAccepted();
    });

    socket.on('disconnect', () => {
      if (games.isClosed()) return;
      try {
        unbindPlayer();
      } catch (err) {
        logger.error('game socket disconnect failed', { err: err instanceof Error ? err.stack : String(err) });
      }
    });
  });
}
