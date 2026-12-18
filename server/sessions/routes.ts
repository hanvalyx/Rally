/**
 * Live-session HTTP API (docs/ARCHITECTURE.md §5 "Sessions"), mounted at /api.
 */
import { Router, type Request } from 'express';
import QRCode from 'qrcode';
import type { AppContext } from '../context.ts';
import { publicOrigin } from '../context.ts';
import { all, one } from '../db/db.ts';
import { currentUser } from '../auth/session.ts';
import { requireQuizCapability } from '../quizzes/permissions.ts';
import { HttpError, notFound, parseBody, tooMany } from '../lib/http.ts';
import { clientIp, createRateLimiter } from '../lib/rateLimit.ts';
import { getSessionRow, rowTheme, type SessionRow } from '../game/repo.ts';
import { buildSessionResults, resultsCsv } from '../game/results.ts';
import { shownCast } from '../game/views.ts';
import { createSessionSchema, pinSchema } from '../../shared/validation.ts';
import type { JoinLookup, SessionCreated, SessionListItem } from '../../shared/types.ts';

/** Live sessions started per user (on top of GameManager's concurrent caps). */
const SESSION_CREATE_LIMIT = { windowMs: 10 * 60_000, max: 20 };

interface ListRow {
  id: string;
  quiz_id: string;
  host_id: string;
  quiz_title: string | null;
  pin: string;
  status: SessionListItem['status'];
  phase: SessionListItem['phase'];
  player_count: number;
  created_at: number;
  ended_at: number | null;
  theme: SessionListItem['theme'];
}

const LIST_SQL = `
  SELECT g.id, g.quiz_id, g.host_id, json_extract(s.content, '$.title') AS quiz_title, g.pin, g.status, g.phase,
         (SELECT COUNT(*) FROM players p WHERE p.session_id = g.id AND p.kicked = 0) AS player_count,
         g.created_at, g.ended_at, g.theme
  FROM game_sessions g JOIN quiz_snapshots s ON s.id = g.snapshot_id`;

function toListItem(r: ListRow): SessionListItem {
  return {
    theme: rowTheme(r),
    sessionId: r.id,
    quizId: r.quiz_id,
    quizTitle: r.quiz_title ?? '',
    pin: r.pin,
    status: r.status,
    phase: r.phase,
    playerCount: r.player_count,
    createdAt: r.created_at,
    endedAt: r.ended_at,
  };
}

/** Mounted at /api */
export function sessionsRouter(ctx: AppContext): Router {
  const router = Router();
  const { db } = ctx;
  const origin = (req: Request) => publicOrigin(ctx, req);
  const createLimiter = createRateLimiter(SESSION_CREATE_LIMIT);

  /** Session row the caller may read results for: session host, or `launch` on the quiz. */
  function resultsAccess(req: Request): SessionRow {
    const user = currentUser(req);
    const row = getSessionRow(db, String(req.params.id));
    if (!row) throw notFound('Session not found');
    if (row.host_id !== user.id) requireQuizCapability(db, user.id, row.quiz_id, 'launch');
    return row;
  }

  // Create a live session from the latest (or a given) published snapshot.
  // `theme`: the client sends the host's currently resolved look; without it the server default
  // applies (config.defaultTheme, 'auto' resolved on the server's date — see GameManager.defaultTheme).
  router.post('/quizzes/:id/sessions', (req, res) => {
    const user = currentUser(req);
    const quizId = String(req.params.id);
    requireQuizCapability(db, user.id, quizId, 'launch');
    if (!createLimiter.hit(`session-create:${user.id}`)) throw tooMany('Too many live games started — wait a few minutes and try again');
    const body = parseBody(createSessionSchema, req.body);

    const snap = body.snapshotVersion
      ? one<{ id: string }>(db, 'SELECT id FROM quiz_snapshots WHERE quiz_id = ? AND version = ?', quizId, body.snapshotVersion)
      : one<{ id: string }>(db, 'SELECT id FROM quiz_snapshots WHERE quiz_id = ? ORDER BY version DESC LIMIT 1', quizId);
    if (!snap) {
      if (body.snapshotVersion) throw notFound('That published version does not exist');
      throw new HttpError(422, 'not_published', 'Publish the quiz before starting a live game');
    }
    // Parsed once and shared by every live session of this snapshot.
    const snapshot = ctx.games.snapshot(snap.id);
    if (!snapshot) throw notFound('That published version does not exist');
    if (snapshot.questions.length === 0) throw new HttpError(422, 'not_published', 'This version has no questions');

    const base = origin(req);
    const theme = body.theme ?? ctx.games.defaultTheme();
    const created = ctx.games.createSession({ quizId, hostId: user.id, snapshotId: snap.id, snapshot, origin: base, theme });
    if (!created.ok) {
      if (created.reason === 'host_limit') {
        throw new HttpError(
          409,
          'too_many_sessions',
          `You already have ${ctx.games.limits.perHost} live games running — end one before starting another`,
        );
      }
      if (created.reason === 'server_full') {
        throw new HttpError(503, 'server_busy', 'The server is running as many live games as it can — please try again later');
      }
      throw new HttpError(503, 'pin_unavailable', 'Could not allocate a game PIN — please try again');
    }
    const { session } = created;

    const body201: SessionCreated = {
      theme: session.theme,
      sessionId: session.id,
      pin: session.pin,
      hostUrl: `${base}/host/session/${session.id}`,
      joinUrl: `${base}/join/${session.pin}`,
      displayUrl: `${base}/display/${session.id}`,
    };
    res.status(201).json(body201);
  });

  router.get('/quizzes/:id/sessions', (req, res) => {
    const user = currentUser(req);
    const quizId = String(req.params.id);
    requireQuizCapability(db, user.id, quizId, 'view');
    const rows = all<ListRow>(db, `${LIST_SQL} WHERE g.quiz_id = ? ORDER BY g.created_at DESC LIMIT 200`, quizId);
    res.json({ sessions: rows.map(toListItem) });
  });

  router.get('/sessions', (req, res) => {
    const user = currentUser(req);
    const rows = all<ListRow>(db, `${LIST_SQL} WHERE g.host_id = ? ORDER BY g.created_at DESC LIMIT 200`, user.id);
    res.json({ sessions: rows.map(toListItem) });
  });

  router.get('/sessions/:id', (req, res) => {
    const user = currentUser(req);
    const row = one<ListRow>(db, `${LIST_SQL} WHERE g.id = ?`, String(req.params.id));
    if (!row || row.host_id !== user.id) throw notFound('Session not found');
    res.json({ session: toListItem(row) });
  });

  router.get('/sessions/:id/results', (req, res) => {
    const row = resultsAccess(req);
    const bundle = buildSessionResults(db, row);
    if (!bundle) throw notFound('Session content not found');
    res.setHeader('Cache-Control', 'no-store');
    res.json(bundle.results);
  });

  router.get('/sessions/:id/results.csv', (req, res) => {
    const row = resultsAccess(req);
    const bundle = buildSessionResults(db, row);
    if (!bundle) throw notFound('Session content not found');
    const date = new Date(row.created_at).toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="rally-results-${date}-${row.pin}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    // BOM so spreadsheet apps detect UTF-8 nicknames.
    res.send('\uFEFF' + resultsCsv(bundle));
  });

  // Public: QR code of the join URL for an active session.
  router.get('/sessions/:id/qr.svg', async (req, res) => {
    const row = getSessionRow(db, String(req.params.id));
    if (!row || row.status !== 'active') throw notFound('Session not found');
    const svg = await QRCode.toString(`${origin(req)}/join/${row.pin}`, { type: 'svg', margin: 1 });
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(svg);
  });

  // Public PIN lookup used by the join page. Misses are rate-limited strictly per client IP
  // (PIN guessing); hits generously per session + IP, since a whole venue may share one NAT IP.
  router.get('/join/:pin', (req, res) => {
    const pin = pinSchema.safeParse(req.params.pin);
    const session = ctx.games.resolveJoinPin(pin.success ? pin.data : null, clientIp(req), 'lookup');
    if (session === 'rate_limited') throw tooMany('Too many attempts — wait a minute and try again');
    if (session === 'not_found') throw notFound('No game is running with that PIN');
    const { joinable, reason } = session.joinability();
    const lookup: JoinLookup = {
      theme: session.theme,
      // The session host's Christmas cast (public fields only; cached on the session, see GameSession.cast).
      // Classic games never show it, so they send the default cartoon cast instead of the host's photos.
      cast: shownCast(session.theme, session.cast),
      sessionId: session.id,
      quizTitle: session.snapshot.title,
      phase: session.phase,
      joinable,
    };
    if (reason) lookup.reason = reason;
    res.json(lookup);
  });

  return router;
}
