/**
 * Sessions HTTP API: create (launch capability, snapshots, PIN allocation), listing,
 * results + CSV export, QR code, PIN lookup.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Socket } from 'socket.io-client';
import { ApiClient, connectSocket, createUserDirect, emitAck, insertPublishedQuiz, snapQuestion, startTestServer, waitFor, type TestServer } from './helpers.ts';
import { one, run } from '../server/db/db.ts';
import { csvCell, toCsv } from '../server/game/results.ts';
import type { JoinLookup, PlayerJoinOk, SessionCreated, SessionListItem, SessionResults, SessionStateMessage, SnapshotQuestion } from '../shared/types.ts';

let srv: TestServer;
const sockets: Socket[] = [];

beforeEach(async () => {
  srv = await startTestServer();
});

afterEach(async () => {
  for (const s of sockets.splice(0)) s.close();
  await srv.close();
});

function client(cookie = '') {
  const api = new ApiClient(srv.baseUrl);
  api.cookie = cookie;
  return api;
}

function addCollaborator(quizId: string, userId: string, role: 'host' | 'editor', addedBy: string) {
  run(srv.app.ctx.db, 'INSERT INTO quiz_collaborators (quiz_id, user_id, role, added_by, created_at) VALUES (?, ?, ?, ?, ?)', quizId, userId, role, addedBy, Date.now());
}

function world(questions: SnapshotQuestion[] = [snapQuestion('single')]) {
  const db = srv.app.ctx.db;
  const owner = createUserDirect(db, 'owner@x.test', 'Owner');
  const hostCollab = createUserDirect(db, 'host@x.test', 'Hosty');
  const editor = createUserDirect(db, 'editor@x.test', 'Eddie');
  const stranger = createUserDirect(db, 'stranger@x.test', 'Stranger');
  const quiz = insertPublishedQuiz(db, owner.userId, questions, 'Friday Rally');
  addCollaborator(quiz.quizId, hostCollab.userId, 'host', owner.userId);
  addCollaborator(quiz.quizId, editor.userId, 'editor', owner.userId);
  return { owner, hostCollab, editor, stranger, quiz };
}

async function gameSocket(cookie?: string) {
  const s = await connectSocket(srv.baseUrl, '/game', cookie);
  sockets.push(s);
  return s;
}

describe('POST /api/quizzes/:id/sessions', () => {
  it('requires the launch capability: owner/host collaborator 201, editor 403, stranger 404, anonymous 401', async () => {
    const w = world();
    const path = `/api/quizzes/${w.quiz.quizId}/sessions`;

    const res = await client(w.owner.cookie).post<SessionCreated>(path, {});
    expect(res.status).toBe(201);
    const { sessionId, pin } = res.body;
    expect(pin).toMatch(/^\d{6}$/);
    expect(res.body).toEqual({
      // No theme sent: the server default (auto → by season, tests/theme.test.ts pins the date).
      theme: expect.stringMatching(/^(classic|christmas)$/),
      sessionId,
      pin,
      hostUrl: `${srv.baseUrl}/host/session/${sessionId}`,
      joinUrl: `${srv.baseUrl}/join/${pin}`,
      displayUrl: `${srv.baseUrl}/display/${sessionId}`,
    });

    expect((await client(w.hostCollab.cookie).post(path, {})).status).toBe(201);
    const ed = await client(w.editor.cookie).post(path, {});
    expect(ed.status).toBe(403);
    expect(ed.body.error.code).toBe('forbidden');
    expect((await client(w.stranger.cookie).post(path, {})).status).toBe(404);
    expect((await client().post(path, {})).status).toBe(401);
    expect((await client(w.owner.cookie).post(`/api/quizzes/${randomUUID()}/sessions`, {})).status).toBe(404);
  });

  it('uses the latest or a requested snapshot; never-published quizzes get 422 not_published', async () => {
    const w = world();
    const owner = client(w.owner.cookie);
    expect((await owner.post(`/api/quizzes/${w.quiz.quizId}/sessions`, { snapshotVersion: 1 })).status).toBe(201);
    expect((await owner.post(`/api/quizzes/${w.quiz.quizId}/sessions`, { snapshotVersion: 7 })).status).toBe(404);
    expect((await owner.post(`/api/quizzes/${w.quiz.quizId}/sessions`, { snapshotVersion: 'one' })).status).toBe(400);

    const draftId = randomUUID();
    run(srv.app.ctx.db, `INSERT INTO quizzes (id, owner_id, title, created_at, updated_at) VALUES (?, ?, 'Draft', ?, ?)`, draftId, w.owner.userId, Date.now(), Date.now());
    const res = await owner.post(`/api/quizzes/${draftId}/sessions`, {});
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('not_published');
  });

  it('allocates unique PINs among active sessions, retries on collision and reuses released PINs', async () => {
    const w = world();
    const owner = client(w.owner.cookie);
    const path = `/api/quizzes/${w.quiz.quizId}/sessions`;
    const pins = new Set<string>();
    for (let i = 0; i < 25; i++) pins.add((await owner.post<SessionCreated>(path, {})).body.pin);
    expect(pins.size).toBe(25);

    // Forced collision: the generator repeats a PIN that is already active.
    const games = srv.app.ctx.games;
    const original = games.pinFactory;
    const sequence = ['123456', '123456', '123456', '654321'];
    games.pinFactory = () => sequence.shift() ?? original();
    const first = (await owner.post<SessionCreated>(path, {})).body;
    const second = (await owner.post<SessionCreated>(path, {})).body;
    expect(first.pin).toBe('123456');
    expect(second.pin).toBe('654321');

    // Once a session ends its PIN is released (partial unique index on active sessions).
    const host = await gameSocket(w.owner.cookie);
    expect(await emitAck(host, 'host:action', { sessionId: first.sessionId, action: 'cancel' })).toEqual({ ok: true });
    games.pinFactory = () => '123456';
    const third = await owner.post<SessionCreated>(path, {});
    expect(third.status).toBe(201);
    expect(third.body.pin).toBe('123456');
    expect(third.body.sessionId).not.toBe(first.sessionId);
    games.pinFactory = original;
  });

  it('caps live sessions per host: a relaunch replaces the oldest EMPTY lobby of the same quiz, otherwise 409', async () => {
    const w = world();
    const other = insertPublishedQuiz(srv.app.ctx.db, w.owner.userId, [snapQuestion('single')], 'Other quiz');
    const owner = client(w.owner.cookie);
    const games = srv.app.ctx.games;
    const perHost = games.limits.perHost;
    const launch = (quizId = w.quiz.quizId) => owner.post<SessionCreated>(`/api/quizzes/${quizId}/sessions`, {});

    const created: SessionCreated[] = [];
    for (let i = 0; i < perHost; i++) created.push((await launch()).body);
    expect(games.activeForHost(w.owner.userId)).toHaveLength(perHost);

    // One more launch of the same quiz: the oldest empty lobby is ended, the host stays at the cap.
    const extra = await launch();
    expect(extra.status).toBe(201);
    expect(games.activeForHost(w.owner.userId)).toHaveLength(perHost);
    expect(games.get(created[0].sessionId)?.phase).toBe('CANCELLED');
    expect(one(srv.app.ctx.db, 'SELECT status FROM game_sessions WHERE id = ?', created[0].sessionId)).toEqual({ status: 'cancelled' });
    expect((await client().get(`/api/join/${created[0].pin}`)).status).toBe(404);

    // A different quiz has no lobby to replace → 409.
    const res = await owner.post(`/api/quizzes/${other.quizId}/sessions`, {});
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('too_many_sessions');

    // Lobbies with players waiting are never replaced.
    const live = games.activeForHost(w.owner.userId);
    for (const [i, s] of live.entries()) {
      const sock = await gameSocket();
      expect(await emitAck<PlayerJoinOk>(sock, 'player:join', { pin: s.pin, nickname: `Waiting ${i}` })).toMatchObject({ ok: true });
    }
    expect((await launch()).status).toBe(409);
    expect(games.activeForHost(w.owner.userId).map((s) => s.id).sort()).toEqual(live.map((s) => s.id).sort());

    // Ending one frees a slot; other hosts are unaffected.
    const host = await gameSocket(w.owner.cookie);
    expect(await emitAck(host, 'host:action', { sessionId: live[0].id, action: 'cancel' })).toEqual({ ok: true });
    expect((await launch(other.quizId)).status).toBe(201);
    expect((await client(w.hostCollab.cookie).post(`/api/quizzes/${w.quiz.quizId}/sessions`, {})).status).toBe(201);
  });

  it('caps live sessions server-wide (503) and shares one parsed snapshot between sessions', async () => {
    const w = world();
    const games = srv.app.ctx.games;
    games.limits = { ...games.limits, global: 3 };
    const a = await client(w.owner.cookie).post<SessionCreated>(`/api/quizzes/${w.quiz.quizId}/sessions`, {});
    const b = await client(w.owner.cookie).post<SessionCreated>(`/api/quizzes/${w.quiz.quizId}/sessions`, {});
    const c = await client(w.hostCollab.cookie).post<SessionCreated>(`/api/quizzes/${w.quiz.quizId}/sessions`, {});
    expect([a.status, b.status, c.status]).toEqual([201, 201, 201]);
    const full = await client(w.hostCollab.cookie).post(`/api/quizzes/${w.quiz.quizId}/sessions`, {});
    expect(full.status).toBe(503);
    expect(full.body.error.code).toBe('server_busy');
    expect(games.activeCount()).toBe(3);

    const snapshots = new Set([a, b, c].map((r) => games.get(r.body.sessionId)!.snapshot));
    expect(snapshots.size).toBe(1);
  });

  it('rate-limits session creation per user when rate limits are on', async () => {
    await srv.close();
    srv = await startTestServer({ disableRateLimit: false });
    const w = world();
    const owner = client(w.owner.cookie);
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) statuses.push((await owner.post(`/api/quizzes/${w.quiz.quizId}/sessions`, {})).status);
    expect(statuses.slice(0, 20).every((s) => s === 201)).toBe(true); // replacing empty lobbies keeps the host at the cap
    expect(statuses[20]).toBe(429);
    expect(srv.app.ctx.games.activeForHost(w.owner.userId)).toHaveLength(srv.app.ctx.games.limits.perHost);
    // Another user is unaffected.
    expect((await client(w.hostCollab.cookie).post(`/api/quizzes/${w.quiz.quizId}/sessions`, {})).status).toBe(201);
  });
});

describe('session listing', () => {
  it('lists sessions by quiz (view) and by host; single session is host-only', async () => {
    const w = world();
    const created = (await client(w.hostCollab.cookie).post<SessionCreated>(`/api/quizzes/${w.quiz.quizId}/sessions`, { theme: 'christmas' })).body;

    const byQuiz = await client(w.editor.cookie).get<{ sessions: SessionListItem[] }>(`/api/quizzes/${w.quiz.quizId}/sessions`);
    expect(byQuiz.status).toBe(200);
    expect(byQuiz.body.sessions).toEqual([
      expect.objectContaining({
        theme: 'christmas',
        sessionId: created.sessionId,
        quizId: w.quiz.quizId,
        quizTitle: 'Friday Rally',
        pin: created.pin,
        status: 'active',
        phase: 'LOBBY',
        playerCount: 0,
        endedAt: null,
      }),
    ]);
    expect((await client(w.stranger.cookie).get(`/api/quizzes/${w.quiz.quizId}/sessions`)).status).toBe(404);

    const mine = await client(w.hostCollab.cookie).get<{ sessions: SessionListItem[] }>('/api/sessions');
    expect(mine.body.sessions.map((s) => [s.sessionId, s.theme])).toEqual([[created.sessionId, 'christmas']]);
    expect((await client(w.owner.cookie).get<{ sessions: SessionListItem[] }>('/api/sessions')).body.sessions).toEqual([]);
    expect((await client().get('/api/sessions')).status).toBe(401);

    const one = await client(w.hostCollab.cookie).get<{ session: SessionListItem }>(`/api/sessions/${created.sessionId}`);
    expect(one.body.session).toMatchObject({ sessionId: created.sessionId, theme: 'christmas' });
    expect((await client(w.owner.cookie).get(`/api/sessions/${created.sessionId}`)).status).toBe(404);
  });
});

describe('results', () => {
  async function playQuickGame(w: ReturnType<typeof world>, q: SnapshotQuestion) {
    const created = (await client(w.hostCollab.cookie).post<SessionCreated>(`/api/quizzes/${w.quiz.quizId}/sessions`, {})).body;
    const host = await gameSocket(w.hostCollab.cookie);
    expect(await emitAck(host, 'host:attach', { sessionId: created.sessionId })).toEqual({ ok: true });
    const dan = await gameSocket();
    const eve = await gameSocket();
    const danAck = await emitAck<PlayerJoinOk>(dan, 'player:join', { pin: created.pin, nickname: '+Dan' });
    await emitAck<PlayerJoinOk>(eve, 'player:join', { pin: created.pin, nickname: '-Eve' });
    const open = waitFor<SessionStateMessage>(dan, 'session_state', (m) => m.view.phase === 'QUESTION_OPEN');
    await emitAck(host, 'host:action', { sessionId: created.sessionId, action: 'start' });
    await open;
    expect(await emitAck(dan, 'player:answer', { sessionId: created.sessionId, questionIndex: 0, optionIds: [q.options[0].id], submissionId: randomUUID() })).toMatchObject({
      ok: true,
    });
    const revealed = waitFor<SessionStateMessage>(host, 'session_state', (m) => m.view.phase === 'REVEAL');
    await emitAck(host, 'host:action', { sessionId: created.sessionId, action: 'close' });
    await revealed;
    await emitAck(host, 'host:action', { sessionId: created.sessionId, action: 'show_leaderboard' });
    const finished = waitFor<SessionStateMessage>(host, 'session_state', (m) => m.view.phase === 'FINISHED');
    await emitAck(host, 'host:action', { sessionId: created.sessionId, action: 'finish' });
    await finished;
    return { ...created, danId: danAck.playerId };
  }

  it('returns standings and per-question stats to the session host and quiz launchers only', async () => {
    const q1 = snapQuestion('single', { options: ['Paris', 'Rome', 'Oslo'], correct: [0] });
    const q2 = snapQuestion('truefalse');
    const w = world([q1, q2]);
    const game = await playQuickGame(w, q1);

    const res = await client(w.hostCollab.cookie).get<SessionResults>(`/api/sessions/${game.sessionId}/results`);
    expect(res.status).toBe(200);
    const r = res.body;
    expect(r).toMatchObject({ sessionId: game.sessionId, quizTitle: 'Friday Rally', status: 'finished', phase: 'FINISHED', playerCount: 2 });
    expect(r.endedAt).toBeGreaterThanOrEqual(r.createdAt);
    expect(r.standings.map((e) => [e.nickname, e.rank])).toEqual([
      ['+Dan', 1],
      ['-Eve', 2],
    ]);
    expect(r.standings[0].score).toBeGreaterThan(500);
    expect(r.questions).toHaveLength(2);
    expect(r.questions[0]).toMatchObject({
      index: 0,
      questionId: q1.id,
      type: 'single',
      answeredCount: 1,
      correctCount: 1,
      partialCount: 0,
      counts: { [q1.options[0].id]: 1, [q1.options[1].id]: 0, [q1.options[2].id]: 0 },
      options: q1.options.map((o) => ({ id: o.id, text: o.text, isCorrect: o.isCorrect })),
    });
    expect(r.questions[0].averageResponseMs).toBeGreaterThanOrEqual(0);
    expect(r.questions[1]).toMatchObject({ index: 1, answeredCount: 0, correctCount: 0, partialCount: 0, averageResponseMs: null });
    // Streaks as of the last played question (the game was finished after Q1).
    expect(r.standings.map((e) => [e.nickname, e.streak])).toEqual([
      ['+Dan', 1],
      ['-Eve', 0],
    ]);

    expect((await client(w.owner.cookie).get(`/api/sessions/${game.sessionId}/results`)).status).toBe(200); // launch cap
    expect((await client(w.editor.cookie).get(`/api/sessions/${game.sessionId}/results`)).status).toBe(403);
    expect((await client(w.stranger.cookie).get(`/api/sessions/${game.sessionId}/results`)).status).toBe(404);
    expect((await client().get(`/api/sessions/${game.sessionId}/results`)).status).toBe(401);
    expect((await client(w.owner.cookie).get(`/api/sessions/${randomUUID()}/results`)).status).toBe(404);
  });

  it('exports CSV with formula-injection protection', async () => {
    const q1 = snapQuestion('single');
    const w = world([q1, snapQuestion('single')]);
    const game = await playQuickGame(w, q1);

    const res = await client(w.hostCollab.cookie).get(`/api/sessions/${game.sessionId}/results.csv`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/csv/);
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="rally-results-.*\.csv"$/);
    const lines = res.text.replace(/^\uFEFF/, '').trimEnd().split('\r\n');
    // Baseline column positions are unchanged; the partial-credit count is appended as the last column.
    expect(lines[0]).toBe('Rank,Nickname,Score,Correct,Q1,Q2,Partial');
    const [rank, nick, score, correct, q1pts, q2pts, partial] = lines[1].split(',');
    expect([rank, nick, correct, q2pts, partial]).toEqual(['1', "'+Dan", '1', '', '0']);
    expect(Number(score)).toBe(Number(q1pts));
    expect(lines[2]).toBe("2,'-Eve,0,0,0,,0");
    expect((await client(w.editor.cookie).get(`/api/sessions/${game.sessionId}/results.csv`)).status).toBe(403);
  });

  it('csvCell escapes quotes, separators, newlines and formula prefixes', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('=HYPERLINK("http://evil")')).toBe(`"'=HYPERLINK(""http://evil"")"`);
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-2')).toBe("'-2");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('\tcmd')).toBe("'\tcmd");
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
    expect(csvCell(-5)).toBe('-5'); // numbers are data, not formulas
    expect(csvCell(null)).toBe('');
    expect(toCsv([['a', 1], ['=x', null]])).toBe("a,1\r\n'=x,\r\n");
  });
});

describe('public endpoints', () => {
  it('qr.svg returns an SVG QR code for active sessions', async () => {
    const w = world();
    const created = (await client(w.owner.cookie).post<SessionCreated>(`/api/quizzes/${w.quiz.quizId}/sessions`, {})).body;
    const res = await client().get(`/api/sessions/${created.sessionId}/qr.svg`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^image\/svg\+xml/);
    expect(res.text).toMatch(/<svg[\s\S]*<\/svg>/);
    expect((await client().get(`/api/sessions/${randomUUID()}/qr.svg`)).status).toBe(404);
  });

  it('GET /api/join/:pin looks up active sessions', async () => {
    const w = world();
    const created = (await client(w.owner.cookie).post<SessionCreated>(`/api/quizzes/${w.quiz.quizId}/sessions`, {})).body;
    const res = await client().get<JoinLookup>(`/api/join/${created.pin}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      theme: created.theme,
      // The host has no Christmas cast saved: both default slots (cartoon faces). See tests/cast.test.ts.
      cast: [
        { slot: 1, name: '', costume: 'santa', headUrl: null },
        { slot: 2, name: '', costume: 'elf', headUrl: null },
      ],
      sessionId: created.sessionId,
      quizTitle: 'Friday Rally',
      phase: 'LOBBY',
      joinable: true,
    });
    const other = created.pin === '111111' ? '222222' : '111111';
    expect((await client().get(`/api/join/${other}`)).status).toBe(404);
    expect((await client().get('/api/join/abc')).status).toBe(404);

    // Ended sessions are no longer found.
    const host = await gameSocket(w.owner.cookie);
    await emitAck(host, 'host:action', { sessionId: created.sessionId, action: 'cancel' });
    expect((await client().get(`/api/join/${created.pin}`)).status).toBe(404);
  });
});
