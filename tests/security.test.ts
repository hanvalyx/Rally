/**
 * Cross-cutting authorization & abuse checks (docs/ARCHITECTURE.md §2, §4):
 * CSRF header + Origin checks (HTTP and Socket.IO), 401/403/404 rules per role, session-host-only
 * control of live games, answer secrecy before REVEAL, no secrets in any response or view,
 * hostile uploads, nickname sanitising, rate limits, malformed handshake cookies, invite-token
 * log redaction, duplication / storage abuse, and the player-data retention purge.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io-client';
import { all, one, run } from '../server/db/db.ts';
import { userFromCookieHeader } from '../server/auth/session.ts';
import { sha256 } from '../server/lib/crypto.ts';
import { redactPath } from '../server/lib/http.ts';
import { logger } from '../server/lib/log.ts';
import { purgeEndedSessions } from '../server/lib/retention.ts';
import { JOIN_LIMITS } from '../server/game/joinGuard.ts';
import { PNG_1x1, createUserDirect, insertPublishedQuiz, snapQuestion, startTestServer, type TestServer } from './helpers.ts';
import { HttpClient, StateTracker, connectSocket, deepKeys, emitAck, type HttpResponse } from '../scripts/lib/client.ts';
import type {
  DisplayView,
  GameView,
  HostView,
  InviteCreated,
  PlayerJoinOk,
  PlayerView,
  QuizDraft,
  SessionCreated,
  SnapshotQuestion,
  SocketError,
} from '../shared/types.ts';
import type { AppConfig } from '../server/config.ts';

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const servers: TestServer[] = [];
const sockets: Socket[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const s of sockets.splice(0)) s.close();
  for (const srv of servers.splice(0)) await srv.close();
});

async function server(overrides: Partial<AppConfig> = {}): Promise<TestServer> {
  const srv = await startTestServer(overrides);
  servers.push(srv);
  return srv;
}

async function socket(baseUrl: string, ns: '/game' | '/editor', opts: Parameters<typeof connectSocket>[2] = {}): Promise<Socket> {
  const s = await connectSocket(baseUrl, ns, { timeoutMs: 5000, ...opts });
  sockets.push(s);
  return s;
}

const cp = (...codes: number[]) => String.fromCodePoint(...codes);
const ZWSP = cp(0x200b); // zero-width space
const ZWJ = cp(0x200d); // zero-width joiner
const RLO = cp(0x202e); // right-to-left override
const BEL = cp(0x07); // control character

const PASSWORDS = { owner: 'owner-Secret-111', editor: 'editor-Secret-222', cohost: 'cohost-Secret-333', stranger: 'stranger-Secret-444' };

async function register(client: HttpClient, email: string, password: string, displayName: string): Promise<string> {
  const res = await client.post<{ user: { id: string } }>('/api/auth/register', { email, password, displayName });
  expect(res.status).toBe(201);
  return res.body.user.id;
}

/** A complete single-choice question body for PUT /questions/:qid. */
function questionBody(revision: number) {
  return {
    type: 'single',
    prompt: 'Which colour is the sky on a clear day?',
    imageKey: null,
    imageAlt: '',
    durationSec: 20,
    points: 1000,
    explanation: 'Rayleigh scattering.',
    options: [
      { id: randomUUID(), text: 'Blue', imageKey: null, imageAlt: '', isCorrect: true },
      { id: randomUUID(), text: 'Green', imageKey: null, imageAlt: '', isCorrect: false },
    ],
    baseRevision: revision,
  };
}

/** Owner + editor collaborator + host collaborator + stranger on one published quiz (all over HTTP). */
async function setupRoles(srv: TestServer, listener?: ConstructorParameters<typeof HttpClient>[1]) {
  const owner = new HttpClient(srv.baseUrl, listener);
  const editor = new HttpClient(srv.baseUrl, listener);
  const cohost = new HttpClient(srv.baseUrl, listener);
  const stranger = new HttpClient(srv.baseUrl, listener);
  const ownerId = await register(owner, 'owner@sec.test', PASSWORDS.owner, 'Owner');
  const editorId = await register(editor, 'editor@sec.test', PASSWORDS.editor, 'Editor');
  await register(cohost, 'cohost@sec.test', PASSWORDS.cohost, 'Co-host');
  await register(stranger, 'stranger@sec.test', PASSWORDS.stranger, 'Stranger');

  const quiz = (await owner.post<{ quiz: QuizDraft }>('/api/quizzes', { title: 'Secure quiz' })).body.quiz;
  const created = await owner.post(`/api/quizzes/${quiz.id}/questions`, { type: 'single' });
  expect(created.status).toBe(201);
  const questionId: string = created.body.question.id;
  expect((await owner.put(`/api/quizzes/${quiz.id}/questions/${questionId}`, questionBody(created.body.question.revision))).status).toBe(200);

  const editorInvite = (await owner.post<InviteCreated>(`/api/quizzes/${quiz.id}/invites`, { role: 'editor' })).body;
  const hostInvite = (await owner.post<InviteCreated>(`/api/quizzes/${quiz.id}/invites`, { role: 'host' })).body;
  expect((await editor.post(`/api/invites/${editorInvite.token}/redeem`)).body).toEqual({ quizId: quiz.id, role: 'editor' });
  expect((await cohost.post(`/api/invites/${hostInvite.token}/redeem`)).body).toEqual({ quizId: quiz.id, role: 'host' });
  expect((await owner.post(`/api/quizzes/${quiz.id}/publish`)).status).toBe(200);
  return { owner, editor, cohost, stranger, ownerId, editorId, quizId: quiz.id, questionId, editorInvite, hostInvite };
}

/** A launched session on a quiz inserted directly in the DB, with the host attached. */
async function liveGame(srv: TestServer, questions: SnapshotQuestion[]) {
  const db = srv.app.ctx.db;
  const host = createUserDirect(db, 'host@sec.test', 'Host');
  const quiz = insertPublishedQuiz(db, host.userId, questions, 'Secret Answers');
  const api = new HttpClient(srv.baseUrl);
  api.cookie = host.cookie;
  const launched = await api.post<SessionCreated>(`/api/quizzes/${quiz.quizId}/sessions`, {});
  expect(launched.status).toBe(201);
  const { sessionId, pin } = launched.body;

  const hostSock = await socket(srv.baseUrl, '/game', { cookie: host.cookie });
  const hostState = new StateTracker<HostView>(hostSock, 'host');
  expect(await emitAck(hostSock, 'host:attach', { sessionId })).toEqual({ ok: true });
  await hostState.wait((v) => v.phase === 'LOBBY');

  const action = (a: string) => emitAck<{ ok: true } | SocketError>(hostSock, 'host:action', { sessionId, action: a });

  async function joinPlayer(nickname: string) {
    const sock = await socket(srv.baseUrl, '/game');
    const state = new StateTracker<PlayerView>(sock, nickname);
    const ack = await emitAck<PlayerJoinOk | SocketError>(sock, 'player:join', { pin, nickname });
    if (!ack.ok) throw new Error(`join failed: ${ack.code}`);
    await state.wait((v) => v.me.playerId === ack.playerId);
    return { sock, state, ack };
  }

  async function attachDisplay() {
    const sock = await socket(srv.baseUrl, '/game');
    const state = new StateTracker<DisplayView>(sock, 'display');
    expect(await emitAck(sock, 'display:attach', { sessionId })).toEqual({ ok: true });
    await state.wait((v) => v.sessionId === sessionId);
    return { sock, state };
  }

  return { db, host, quiz, api, sessionId, pin, hostSock, hostState, action, joinPlayer, attachDisplay };
}

const REVEALED = ['REVEAL', 'LEADERBOARD', 'FINISHED'];

// ---------------------------------------------------------------------------
// CSRF + Origin
// ---------------------------------------------------------------------------

describe('CSRF and Origin protection', () => {
  it('rejects every mutating request without X-Requested-With (403) and leaves state untouched', async () => {
    const srv = await server();
    const anon = new HttpClient(srv.baseUrl);
    const noHeader = await anon.request('POST', '/api/auth/register', { email: 'x@sec.test', password: 'password123', displayName: 'X' }, { csrf: false });
    expect(noHeader.status).toBe(403);
    expect(noHeader.body.error.code).toBe('forbidden');
    expect(one(srv.app.ctx.db, 'SELECT 1 AS ok FROM users WHERE email = ?', 'x@sec.test')).toBeUndefined();

    const owner = new HttpClient(srv.baseUrl);
    await register(owner, 'owner@sec.test', PASSWORDS.owner, 'Owner');
    expect((await owner.request('POST', '/api/quizzes', { title: 'Nope' }, { csrf: false })).status).toBe(403);
    expect((await owner.get('/api/quizzes')).body.quizzes).toHaveLength(0);

    const quiz = (await owner.post<{ quiz: QuizDraft }>('/api/quizzes', { title: 'Mine' })).body.quiz;
    const attempts: [string, string, unknown][] = [
      ['PATCH', `/api/quizzes/${quiz.id}`, { title: 'Hijacked', description: '', baseRevision: quiz.metaRevision }],
      ['POST', `/api/quizzes/${quiz.id}/questions`, { type: 'single' }],
      ['POST', `/api/quizzes/${quiz.id}/invites`, { role: 'host' }],
      ['DELETE', `/api/quizzes/${quiz.id}`, undefined],
      ['POST', '/api/auth/logout', undefined],
    ];
    for (const [method, p, body] of attempts) {
      const res = await owner.request(method, p, body, { csrf: false });
      expect(res.status, `${method} ${p}`).toBe(403);
    }
    // Nothing changed and the session survived the forged logout.
    const after = (await owner.get<{ quiz: QuizDraft }>(`/api/quizzes/${quiz.id}`)).body.quiz;
    expect(after.title).toBe('Mine');
    expect(after.questions).toHaveLength(0);
    expect((await owner.get(`/api/quizzes/${quiz.id}/invites`)).body.invites).toHaveLength(0);
    // A wrong header value is as bad as none.
    expect((await owner.request('POST', '/api/quizzes', {}, { csrf: false, headers: { 'X-Requested-With': 'XMLHttpRequest' } })).status).toBe(403);
  });

  it('rejects cross-origin state-changing requests even with the CSRF header', async () => {
    const srv = await server();
    const owner = new HttpClient(srv.baseUrl);
    await register(owner, 'owner@sec.test', PASSWORDS.owner, 'Owner');
    for (const origin of ['https://evil.example', 'http://localhost:9999', 'null']) {
      const res = await owner.request('POST', '/api/quizzes', { title: 'x' }, { headers: { Origin: origin } });
      expect(res.status, origin).toBe(403);
    }
    expect((await owner.get('/api/quizzes')).body.quizzes).toHaveLength(0);
    // Same-origin browser requests are fine.
    expect((await owner.request('POST', '/api/quizzes', { title: 'ok' }, { headers: { Origin: srv.baseUrl } })).status).toBe(201);
  });

  it('rejects Socket.IO handshakes from a foreign Origin (websocket and polling)', async () => {
    const srv = await server();
    const { cookie } = createUserDirect(srv.app.ctx.db, 'host@sec.test');
    for (const ns of ['/game', '/editor'] as const) {
      await expect(connectSocket(srv.baseUrl, ns, { cookie, headers: { origin: 'https://evil.example' }, timeoutMs: 3000 })).rejects.toThrow();
    }
    // Polling handshake request is refused before any session is created.
    const polling = await fetch(`${srv.baseUrl}/socket.io/?EIO=4&transport=polling`, { headers: { Origin: 'https://evil.example' } });
    expect(polling.status).toBe(403);
    const okPolling = await fetch(`${srv.baseUrl}/socket.io/?EIO=4&transport=polling`, { headers: { Origin: srv.baseUrl } });
    expect(okPolling.status).toBe(200);
    // Same-origin (and Origin-less, non-browser) handshakes connect.
    expect((await socket(srv.baseUrl, '/game', { headers: { origin: srv.baseUrl } })).connected).toBe(true);
    expect((await socket(srv.baseUrl, '/editor', { cookie })).connected).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Hostile Socket.IO handshakes (one malformed cookie must not kill the process)
// ---------------------------------------------------------------------------

describe('malformed session cookies on socket handshakes', () => {
  const BROKEN = ['rally_sid=%E0%A4%A', 'rally_sid=%', 'theme=dark; rally_sid=%zz%E0'];

  it('userFromCookieHeader treats an undecodable value as signed out (never throws)', async () => {
    const srv = await server();
    const db = srv.app.ctx.db;
    for (const header of BROKEN) expect(userFromCookieHeader(db, header), header).toBeNull();
    const { userId, cookie } = createUserDirect(db, 'ok@sec.test');
    expect(userFromCookieHeader(db, `theme=dark; ${cookie}`)?.id).toBe(userId);
  });

  it('a malformed rally_sid on /editor and /game leaves the server up and the socket signed out', async () => {
    const srv = await server();
    const g = await liveGame(srv, [snapQuestion('single')]);
    const owner = createUserDirect(g.db, 'owner2@sec.test', 'Owner');
    const quiz = insertPublishedQuiz(g.db, owner.userId, [snapQuestion('single')], 'Editable');

    for (const cookie of BROKEN) {
      const editorSock = await socket(srv.baseUrl, '/editor', { cookie });
      expect(await emitAck<SocketError>(editorSock, 'editor:join', { quizId: quiz.quizId })).toMatchObject({ ok: false, code: 'unauthorized' });
      const gameSock = await socket(srv.baseUrl, '/game', { cookie });
      expect(await emitAck<SocketError>(gameSock, 'host:attach', { sessionId: g.sessionId })).toMatchObject({ ok: false, code: 'unauthorized' });
    }

    // Still serving HTTP, the live game and properly signed-in editors.
    expect((await fetch(`${srv.baseUrl}/api/health`)).status).toBe(200);
    expect((await g.joinPlayer('Survivor')).ack.ok).toBe(true);
    expect(await g.action('start')).toEqual({ ok: true });
    const editor = await socket(srv.baseUrl, '/editor', { cookie: owner.cookie });
    expect(await emitAck(editor, 'editor:join', { quizId: quiz.quizId })).toMatchObject({ ok: true });
  });
});

// ---------------------------------------------------------------------------
// Authentication + roles
// ---------------------------------------------------------------------------

describe('authorization rules', () => {
  it('returns 401 for every quiz / host / invite API without a session (public endpoints stay public)', async () => {
    const srv = await server();
    const roles = await setupRoles(srv);
    const launched = await roles.owner.post<SessionCreated>(`/api/quizzes/${roles.quizId}/sessions`, {});
    const { sessionId, pin } = launched.body;
    const anon = new HttpClient(srv.baseUrl);
    const q = roles.quizId;
    const calls: [string, string, unknown?][] = [
      ['GET', '/api/auth/me'],
      ['GET', '/api/quizzes'],
      ['POST', '/api/quizzes', { title: 'x' }],
      ['GET', `/api/quizzes/${q}`],
      ['PATCH', `/api/quizzes/${q}`, { title: 'x', description: '', baseRevision: 1 }],
      ['DELETE', `/api/quizzes/${q}`],
      ['POST', `/api/quizzes/${q}/duplicate`],
      ['POST', `/api/quizzes/${q}/questions`, { type: 'single' }],
      ['PUT', `/api/quizzes/${q}/questions/${roles.questionId}`, questionBody(2)],
      ['PUT', `/api/quizzes/${q}/order`, { questionIds: [roles.questionId] }],
      ['GET', `/api/quizzes/${q}/validate`],
      ['POST', `/api/quizzes/${q}/publish`],
      ['GET', `/api/quizzes/${q}/collaborators`],
      ['GET', `/api/quizzes/${q}/invites`],
      ['POST', `/api/quizzes/${q}/invites`, { role: 'editor' }],
      ['POST', `/api/quizzes/${q}/sessions`, {}],
      ['GET', `/api/quizzes/${q}/sessions`],
      ['GET', '/api/sessions'],
      ['GET', `/api/sessions/${sessionId}`],
      ['GET', `/api/sessions/${sessionId}/results`],
      ['GET', `/api/sessions/${sessionId}/results.csv`],
      ['GET', `/api/invites/${roles.editorInvite.token}`],
      ['POST', `/api/invites/${roles.editorInvite.token}/redeem`],
    ];
    for (const [method, p, body] of calls) {
      const res = await anon.request(method, p, body);
      expect(res.status, `${method} ${p}`).toBe(401);
    }
    const upload = new FormData();
    upload.append('file', new Blob([new Uint8Array(PNG_1x1)], { type: 'image/png' }), 'a.png');
    expect((await anon.request('POST', `/api/quizzes/${q}/media`, undefined, { form: upload })).status).toBe(401);

    // Signed-out sockets cannot join the editor or attach as host.
    const editorSock = await socket(srv.baseUrl, '/editor');
    expect(await emitAck<SocketError>(editorSock, 'editor:join', { quizId: q })).toMatchObject({ ok: false, code: 'unauthorized' });
    const gameSock = await socket(srv.baseUrl, '/game');
    expect(await emitAck<SocketError>(gameSock, 'host:attach', { sessionId })).toMatchObject({ ok: false, code: 'unauthorized' });

    // Players and projectors need no account.
    expect((await anon.get(`/api/join/${pin}`)).status).toBe(200);
    expect((await anon.get(`/api/sessions/${sessionId}/qr.svg`)).status).toBe(200);
    // Nothing was changed by the anonymous calls.
    expect(one(srv.app.ctx.db, 'SELECT deleted_at FROM quizzes WHERE id = ?', q)).toEqual({ deleted_at: null });
  });

  it('editor collaborators can edit but cannot publish, launch, see results or manage access (403); strangers get 404', async () => {
    const srv = await server();
    const r = await setupRoles(srv);
    const q = r.quizId;

    // Editor CAN view and edit.
    const draft = (await r.editor.get<{ quiz: QuizDraft }>(`/api/quizzes/${q}`)).body.quiz;
    expect(draft.role).toBe('editor');
    expect((await r.editor.put(`/api/quizzes/${q}/questions/${r.questionId}`, questionBody(draft.questions[0].revision))).status).toBe(200);

    const session = (await r.owner.post<SessionCreated>(`/api/quizzes/${q}/sessions`, {})).body;
    const forbidden: [string, string, unknown?][] = [
      ['POST', `/api/quizzes/${q}/publish`],
      ['POST', `/api/quizzes/${q}/sessions`, {}],
      ['GET', `/api/quizzes/${q}/invites`],
      ['POST', `/api/quizzes/${q}/invites`, { role: 'editor' }],
      ['DELETE', `/api/quizzes/${q}/invites/${r.editorInvite.invite.id}`],
      ['DELETE', `/api/quizzes/${q}/collaborators/${r.ownerId}`],
      ['DELETE', `/api/quizzes/${q}`],
      ['GET', `/api/sessions/${session.sessionId}/results`],
      ['GET', `/api/sessions/${session.sessionId}/results.csv`],
    ];
    for (const [method, p, body] of forbidden) {
      const res = await r.editor.request(method, p, body);
      expect(res.status, `editor ${method} ${p}`).toBe(403);
    }
    // ...and cannot control the owner's live session.
    const editorSock = await socket(srv.baseUrl, '/game', { cookie: r.editor.cookie });
    expect(await emitAck(editorSock, 'host:attach', { sessionId: session.sessionId })).toMatchObject({ ok: false, code: 'forbidden' });

    // Host collaborators may launch but still not manage access.
    expect((await r.cohost.post(`/api/quizzes/${q}/sessions`, {})).status).toBe(201);
    expect((await r.cohost.get(`/api/quizzes/${q}/invites`)).status).toBe(403);
    expect((await r.cohost.delete(`/api/quizzes/${q}/collaborators/${r.editorId}`)).status).toBe(403);

    // Strangers learn nothing (404, not 403).
    for (const [method, p, body] of [
      ['GET', `/api/quizzes/${q}`],
      ['POST', `/api/quizzes/${q}/publish`],
      ['POST', `/api/quizzes/${q}/sessions`, {}],
      ['GET', `/api/quizzes/${q}/collaborators`],
      ['GET', `/api/sessions/${session.sessionId}/results`],
    ] as [string, string, unknown?][]) {
      expect((await r.stranger.request(method, p, body)).status, `stranger ${method} ${p}`).toBe(404);
    }
    // Invites were not touched by any of the forbidden calls.
    const invites = (await r.owner.get(`/api/quizzes/${q}/invites`)).body.invites;
    expect(invites.every((i: { revokedAt: number | null }) => i.revokedAt === null)).toBe(true);
    expect(all(srv.app.ctx.db, 'SELECT user_id FROM quiz_collaborators WHERE quiz_id = ?', q)).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Live game authorization + secrecy
// ---------------------------------------------------------------------------

describe('live game authorization', () => {
  it('only the session host can attach or control; host collaborators and other users are refused', async () => {
    const srv = await server();
    const g = await liveGame(srv, [snapQuestion('single'), snapQuestion('truefalse')]);
    const db = srv.app.ctx.db;
    const other = createUserDirect(db, 'other@sec.test', 'Other');
    const cohost = createUserDirect(db, 'cohost@sec.test', 'Co-host');
    run(db, `INSERT INTO quiz_collaborators (quiz_id, user_id, role, created_at) VALUES (?, ?, 'host', ?)`, g.quiz.quizId, cohost.userId, Date.now());

    for (const user of [other, cohost]) {
      const sock = await socket(srv.baseUrl, '/game', { cookie: user.cookie });
      expect(await emitAck(sock, 'host:attach', { sessionId: g.sessionId })).toMatchObject({ ok: false, code: 'forbidden' });
      expect(await emitAck(sock, 'host:action', { sessionId: g.sessionId, action: 'start' })).toMatchObject({ ok: false, code: 'forbidden' });
      expect(await emitAck(sock, 'host:lock_join', { sessionId: g.sessionId, locked: true })).toMatchObject({ ok: false, code: 'forbidden' });
      const api = new HttpClient(srv.baseUrl);
      api.cookie = user.cookie;
      expect((await api.get(`/api/sessions/${g.sessionId}`)).status).toBe(404);
    }
    const row = one<{ phase: string; join_locked: number }>(db, 'SELECT phase, join_locked FROM game_sessions WHERE id = ?', g.sessionId);
    expect(row).toEqual({ phase: 'LOBBY', join_locked: 0 });
  });

  it('a player socket cannot send host:action / host:kick or answer for another session', async () => {
    const srv = await server();
    const g = await liveGame(srv, [snapQuestion('single')]);
    const alice = await g.joinPlayer('Alice');
    const bob = await g.joinPlayer('Bob');
    expect(await emitAck(alice.sock, 'host:action', { sessionId: g.sessionId, action: 'start' })).toMatchObject({ ok: false, code: 'unauthorized' });
    expect(await emitAck(alice.sock, 'host:action', { sessionId: g.sessionId, action: 'cancel' })).toMatchObject({ ok: false, code: 'unauthorized' });
    expect(await emitAck(alice.sock, 'host:kick', { sessionId: g.sessionId, playerId: bob.ack.playerId })).toMatchObject({ ok: false, code: 'unauthorized' });
    expect(await emitAck(alice.sock, 'host:lock_join', { sessionId: g.sessionId, locked: true })).toMatchObject({ ok: false, code: 'unauthorized' });
    expect(one(g.db, 'SELECT phase FROM game_sessions WHERE id = ?', g.sessionId)).toEqual({ phase: 'LOBBY' });
    expect(one(g.db, 'SELECT kicked FROM players WHERE id = ?', bob.ack.playerId)).toEqual({ kicked: 0 });

    // A socket can only answer as the player it joined as, in that player's session.
    const outsider = await socket(srv.baseUrl, '/game');
    const answer = { sessionId: g.sessionId, questionIndex: 0, optionIds: ['whatever1'], submissionId: randomUUID() };
    expect(await emitAck(outsider, 'player:answer', answer)).toMatchObject({ ok: false, code: 'unauthorized' });
    expect(await emitAck(alice.sock, 'player:answer', { ...answer, sessionId: randomUUID() })).toMatchObject({ ok: false, code: 'unauthorized' });
  });

  it('never sends isCorrect / correctOptionIds / explanations to the projector or phones before REVEAL', async () => {
    const srv = await server();
    const q1 = { ...snapQuestion('single', { options: ['Red', 'Blue', 'Green'], correct: [1] }), explanation: 'SECRET-EXPLANATION-ONE' };
    const q2 = { ...snapQuestion('multi', { options: ['A', 'B', 'C', 'D'], correct: [0, 3] }), explanation: 'SECRET-EXPLANATION-TWO' };
    const g = await liveGame(srv, [q1, q2]);
    const display = await g.attachDisplay();
    const alice = await g.joinPlayer('Alice');
    const bob = await g.joinPlayer('Bob');

    // Q1: answered by everyone → auto-lock → reveal.
    expect(await g.action('start')).toEqual({ ok: true });
    await alice.state.wait((v) => v.phase === 'QUESTION_OPEN');
    const lateDisplay = await g.attachDisplay(); // projector opened mid-question
    const answer = (p: typeof alice, optionId: string) =>
      emitAck<{ ok: boolean }>(p.sock, 'player:answer', { sessionId: g.sessionId, questionIndex: 0, optionIds: [optionId], submissionId: randomUUID() });
    expect((await answer(alice, q1.options[0].id)).ok).toBe(true);
    expect((await answer(bob, q1.options[1].id)).ok).toBe(true);
    const reveal1 = await display.state.wait((v) => v.phase === 'REVEAL' && v.questionIndex === 0);
    expect(reveal1.reveal?.correctOptionIds).toEqual([q1.options[1].id]); // positive control: revealed at REVEAL
    expect(reveal1.reveal?.explanation).toBe('SECRET-EXPLANATION-ONE');
    expect(await g.action('show_leaderboard')).toEqual({ ok: true });
    await display.state.wait((v) => v.phase === 'LEADERBOARD');

    // Q2: pause + resume while open, then the host closes it.
    expect(await g.action('next')).toEqual({ ok: true });
    await alice.state.wait((v) => v.phase === 'QUESTION_OPEN' && v.questionIndex === 1);
    expect(await g.action('pause')).toEqual({ ok: true });
    await display.state.wait((v) => v.phase === 'PAUSED');
    expect(await g.action('resume')).toEqual({ ok: true });
    await display.state.wait((v) => v.phase === 'QUESTION_OPEN' && v.questionIndex === 1);
    expect(await g.action('close')).toEqual({ ok: true });
    const reveal2 = await bob.state.wait((v) => v.phase === 'REVEAL' && v.questionIndex === 1);
    expect(reveal2.result?.correctOptionIds.sort()).toEqual([q2.options[0].id, q2.options[3].id].sort());
    expect(await g.action('show_leaderboard')).toEqual({ ok: true });
    expect(await g.action('finish')).toEqual({ ok: true });
    await display.state.wait((v) => v.phase === 'FINISHED');
    await alice.state.wait((v) => v.phase === 'FINISHED');

    const audiences: [string, StateTracker<GameView>][] = [
      ['display', display.state as StateTracker<GameView>],
      ['late display', lateDisplay.state as StateTracker<GameView>],
      ['alice', alice.state as StateTracker<GameView>],
      ['bob', bob.state as StateTracker<GameView>],
    ];
    const phasesSeen = new Set<string>();
    let preReveal = 0;
    for (const [label, tracker] of audiences) {
      for (const { msg } of tracker.messages) {
        const v = msg.view;
        phasesSeen.add(v.phase);
        const keys = deepKeys(v);
        const json = JSON.stringify(msg);
        expect(keys.has('isCorrect'), `${label} ${v.phase}: isCorrect`).toBe(false);
        if (REVEALED.includes(v.phase)) continue;
        preReveal++;
        expect(keys.has('correctOptionIds'), `${label} ${v.phase}: correctOptionIds`).toBe(false);
        expect(json, `${label} ${v.phase}: explanation`).not.toMatch(/SECRET-EXPLANATION/);
        if (v.role === 'player') expect(v.result).toBeNull();
        else expect(v.reveal).toBeNull();
        for (const o of v.question?.options ?? []) expect(Object.keys(o).sort()).toEqual(['id', 'imageAlt', 'imageUrl', 'text']);
      }
    }
    // The scan really covered the sensitive phases.
    for (const p of ['LOBBY', 'COUNTDOWN', 'QUESTION_OPEN', 'PAUSED', 'ANSWER_LOCKED', 'REVEAL', 'LEADERBOARD', 'FINISHED']) expect(phasesSeen).toContain(p);
    expect(preReveal).toBeGreaterThan(10);
  });

  it('never exposes player reconnect tokens in any view, HTTP response or the database', async () => {
    const srv = await server();
    const g = await liveGame(srv, [snapQuestion('single'), snapQuestion('poll')]);
    const display = await g.attachDisplay();
    const players = [await g.joinPlayer('Alice'), await g.joinPlayer('Bob'), await g.joinPlayer('Cleo')];
    const tokens = players.map((p) => p.ack.reconnectToken);
    expect(tokens.every((t) => typeof t === 'string' && t.length >= 32)).toBe(true); // only in the joiner's own ack

    // Alice refreshes: resumes on a new socket with her token.
    players[0].sock.close();
    const resumed = await socket(srv.baseUrl, '/game');
    const resumedState = new StateTracker<PlayerView>(resumed, 'alice-resumed');
    const ack = await emitAck(resumed, 'player:resume', { sessionId: g.sessionId, playerId: players[0].ack.playerId, reconnectToken: tokens[0] });
    expect(ack).toEqual({ ok: true, sessionId: g.sessionId, playerId: players[0].ack.playerId });
    await resumedState.wait((v) => v.phase === 'LOBBY');

    expect(await g.action('start')).toEqual({ ok: true });
    await players[1].state.wait((v) => v.phase === 'QUESTION_OPEN');
    expect(await g.action('close')).toEqual({ ok: true });
    await players[1].state.wait((v) => v.phase === 'REVEAL');
    expect(await g.action('show_leaderboard')).toEqual({ ok: true });
    await g.hostState.wait((v) => v.phase === 'LEADERBOARD');

    const trackers: StateTracker<GameView>[] = [g.hostState, display.state, resumedState, ...players.map((p) => p.state)] as StateTracker<GameView>[];
    let scanned = 0;
    for (const t of trackers) {
      for (const { msg } of t.messages) {
        scanned++;
        const json = JSON.stringify(msg);
        for (const token of tokens) expect(json.includes(token)).toBe(false);
        const keys = deepKeys(msg);
        expect(keys.has('reconnectToken') || keys.has('tokenHash') || keys.has('reconnect_token_hash')).toBe(false);
      }
    }
    expect(scanned).toBeGreaterThan(20);

    const http: HttpResponse[] = [
      await g.api.get(`/api/sessions/${g.sessionId}`),
      await g.api.get('/api/sessions'),
      await g.api.get(`/api/quizzes/${g.quiz.quizId}/sessions`),
      await g.api.get(`/api/sessions/${g.sessionId}/results`),
      await g.api.get(`/api/sessions/${g.sessionId}/results.csv`),
      await new HttpClient(srv.baseUrl).get(`/api/join/${g.pin}`),
    ];
    for (const res of http) {
      expect(res.status).toBe(200);
      for (const token of tokens) expect(res.text.includes(token)).toBe(false);
      expect(res.text).not.toMatch(/reconnect|token_hash|tokenHash/i);
    }

    // At rest only the SHA-256 is stored.
    const rows = all<{ id: string; reconnect_token_hash: string }>(g.db, 'SELECT id, reconnect_token_hash FROM players WHERE session_id = ?', g.sessionId);
    for (const p of players) {
      const row = rows.find((r) => r.id === p.ack.playerId)!;
      expect(row.reconnect_token_hash).toBe(sha256(p.ack.reconnectToken));
    }
    const dump = JSON.stringify(all(g.db, 'SELECT * FROM players'));
    for (const token of tokens) expect(dump.includes(token)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Secrets in HTTP responses
// ---------------------------------------------------------------------------

describe('secrets in responses', () => {
  it('invite tokens appear only in the one-time InviteCreated response; passwords and hashes never appear', async () => {
    const srv = await server();
    const log: { method: string; path: string; status: number; text: string }[] = [];
    const r = await setupRoles(srv, (info) => log.push(info));
    const q = r.quizId;

    // Exercise every read endpoint that touches users, invites and sessions.
    await r.owner.post('/api/auth/login', { email: 'owner@sec.test', password: PASSWORDS.owner });
    await r.owner.get('/api/auth/me');
    await r.owner.get('/api/quizzes');
    await r.owner.get(`/api/quizzes/${q}`);
    await r.owner.get(`/api/quizzes/${q}/collaborators`);
    await r.editor.get(`/api/quizzes/${q}/collaborators`);
    await r.owner.get(`/api/quizzes/${q}/invites`);
    await r.stranger.get(`/api/invites/${r.editorInvite.token}`);
    await r.stranger.post(`/api/invites/${r.editorInvite.token}/redeem`);
    await r.editor.post(`/api/invites/${r.editorInvite.token}/redeem`); // re-redeem (no-op)
    await r.owner.delete(`/api/quizzes/${q}/invites/${r.editorInvite.invite.id}`);
    await r.stranger.get(`/api/invites/${r.editorInvite.token}`); // revoked preview
    const session = (await r.owner.post<SessionCreated>(`/api/quizzes/${q}/sessions`, {})).body;
    await r.owner.get(`/api/sessions/${session.sessionId}/results`);
    await r.owner.get('/api/sessions');
    await r.owner.post('/api/auth/login', { email: 'owner@sec.test', password: 'wrong-password-1' });

    const created = log.filter((e) => e.method === 'POST' && /\/api\/quizzes\/[^/]+\/invites$/.test(e.path) && e.status === 201);
    expect(created).toHaveLength(2);
    const tokens = [r.editorInvite.token, r.hostInvite.token];
    for (const [i, token] of tokens.entries()) {
      expect(created[i].text.includes(token)).toBe(true);
      const elsewhere = log.filter((e) => e !== created[i] && e.text.includes(token));
      expect(elsewhere.map((e) => `${e.method} ${e.path}`)).toEqual([]);
    }

    const forbiddenText = [...Object.values(PASSWORDS), 'password_hash', 'passwordHash', 'token_hash', 'tokenHash', 'reconnect_token_hash', 'scrypt$'];
    for (const e of log) {
      for (const secret of forbiddenText) expect(e.text.includes(secret), `${e.method} ${e.path} contains ${secret}`).toBe(false);
    }
    // Session cookies are never echoed in a body either.
    for (const c of [r.owner.cookie, r.editor.cookie]) {
      const value = c.split('=')[1];
      expect(log.some((e) => e.text.includes(value))).toBe(false);
    }
    // Invite tokens are only stored hashed.
    const dump = JSON.stringify(all(srv.app.ctx.db, 'SELECT * FROM invites'));
    for (const token of tokens) {
      expect(dump.includes(token)).toBe(false);
      expect(dump.includes(sha256(token))).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// Uploads
// ---------------------------------------------------------------------------

describe('hostile uploads', () => {
  it('rejects SVG (with script) and disguised files; polyglots are served inert', async () => {
    const srv = await server();
    const owner = new HttpClient(srv.baseUrl);
    await register(owner, 'owner@sec.test', PASSWORDS.owner, 'Owner');
    const quiz = (await owner.post<{ quiz: QuizDraft }>('/api/quizzes', { title: 'Uploads' })).body.quiz;
    const svg = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(document.cookie)</script></svg>');
    const html = Buffer.from('<!doctype html><html><body><script>alert(1)</script></body></html>');

    for (const [data, filename, mime] of [
      [svg, 'evil.svg', 'image/svg+xml'],
      [svg, 'evil.png', 'image/png'],
      [html, 'evil.gif', 'image/gif'],
      [Buffer.from('GIF8'), 'short.gif', 'image/gif'],
    ] as [Buffer, string, string][]) {
      const res = await owner.upload(quiz.id, data, filename, mime);
      expect(res.status, filename).toBe(400);
      // Rejected by magic-byte sniffing itself (client MIME type and file name are ignored).
      expect(res.body.error.code, filename).toBe('unsupported_type');
    }
    expect(all(srv.app.ctx.db, 'SELECT key FROM media')).toHaveLength(0);
    const stored = fs.existsSync(path.join(srv.tmpDir, 'uploads')) ? fs.readdirSync(path.join(srv.tmpDir, 'uploads')) : [];
    expect(stored).toEqual([]);

    // A real PNG with HTML appended is accepted as a PNG but served so a browser can never run it.
    const polyglot = Buffer.concat([PNG_1x1, html]);
    const ok = await owner.upload(quiz.id, polyglot, 'page.html', 'text/html');
    expect(ok.status).toBe(201);
    expect(ok.body.key).toMatch(/\.png$/);
    const served = await fetch(srv.baseUrl + ok.body.url);
    expect(served.headers.get('content-type')).toBe('image/png');
    expect(served.headers.get('x-content-type-options')).toBe('nosniff');
    expect(served.headers.get('content-security-policy')).toBe("default-src 'none'");
    // Keys are random and cannot be used for path traversal.
    expect((await fetch(`${srv.baseUrl}/media/..%2F..%2Ftest.db`)).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// Nicknames
// ---------------------------------------------------------------------------

describe('nickname sanitising', () => {
  it('strips control / zero-width / bidi characters, blocks look-alike duplicates and rejects markup', async () => {
    const srv = await server();
    const g = await liveGame(srv, [snapQuestion('single')]);
    const sock = await socket(srv.baseUrl, '/game');
    const join = (nickname: string) => emitAck<PlayerJoinOk | SocketError>(sock, 'player:join', { pin: g.pin, nickname });

    const first = await join(`Al${ZWSP}ice${BEL}`);
    expect(first.ok).toBe(true);
    const roster = await g.hostState.wait((v) => v.roster.length === 1);
    expect(roster.roster[0].nickname).toBe('Alice');
    expect(one(g.db, 'SELECT nickname FROM players WHERE session_id = ?', g.sessionId)).toEqual({ nickname: 'Alice' });

    // Look-alikes of an existing nickname are refused (invisible chars, case, full-width letters).
    for (const lookAlike of [`A${ZWJ}lice`, 'ALICE', '  alice  ', cp(0xff21, 0xff4c, 0xff49, 0xff43, 0xff45)]) {
      const sock2 = await socket(srv.baseUrl, '/game');
      expect(await emitAck(sock2, 'player:join', { pin: g.pin, nickname: lookAlike }), JSON.stringify(lookAlike)).toMatchObject({ ok: false, code: 'nickname_taken' });
    }

    // Nothing visible left / markup / too long → invalid.
    for (const bad of [`${ZWSP}${ZWSP}${ZWSP}`, `${BEL}x`, '<script>alert(1)</script>', 'a'.repeat(21), `${RLO}${RLO}`]) {
      const sock3 = await socket(srv.baseUrl, '/game');
      expect(await emitAck(sock3, 'player:join', { pin: g.pin, nickname: bad }), JSON.stringify(bad)).toMatchObject({ ok: false, code: 'invalid' });
    }

    // Bidi override is removed, whitespace collapsed.
    const sock4 = await socket(srv.baseUrl, '/game');
    expect((await emitAck<PlayerJoinOk | SocketError>(sock4, 'player:join', { pin: g.pin, nickname: `${RLO}Bob   the${ZWSP} Builder` })).ok).toBe(true);
    const names = (await g.hostState.wait((v) => v.roster.length === 2)).roster.map((r) => r.nickname);
    expect(names).toEqual(['Alice', 'Bob the Builder']);
    expect(names.join('')).not.toMatch(/[\u0000-\u001F\u200B-\u200F\u202A-\u202E]/);
  });
});

// ---------------------------------------------------------------------------
// Rate limits (enabled for these tests only)
// ---------------------------------------------------------------------------

describe('rate limits', () => {
  it('returns 429 after 10 login attempts per minute from one IP, even with the right password', async () => {
    const srv = await server({ disableRateLimit: false });
    const victim = new HttpClient(srv.baseUrl);
    await register(victim, 'victim@sec.test', PASSWORDS.owner, 'Victim');
    const attacker = new HttpClient(srv.baseUrl);
    const statuses: number[] = [];
    for (let i = 0; i < 10; i++) statuses.push((await attacker.post('/api/auth/login', { email: 'victim@sec.test', password: `guess-${i}-xyz` })).status);
    expect(statuses).toEqual(Array(10).fill(401));
    const blocked = await attacker.post('/api/auth/login', { email: 'victim@sec.test', password: PASSWORDS.owner });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('rate_limited');
    expect(attacker.cookie).toBe('');
  });

  it('limits PIN guessing per IP (not a whole office joining from one IP) and floods of socket events (30/s)', async () => {
    const srv = await server({ disableRateLimit: false });
    const g = await liveGame(srv, [snapQuestion('single')]);
    // Many phones behind one NAT address all get in (docs §8 / server/game/joinGuard.ts).
    const results: (PlayerJoinOk | SocketError)[] = [];
    for (let i = 0; i < 15; i++) {
      const sock = await socket(srv.baseUrl, '/game');
      results.push(await emitAck(sock, 'player:join', { pin: g.pin, nickname: `Player ${i + 1}` }));
    }
    expect(results.every((r) => r.ok)).toBe(true);
    // Guessing PINs from that address uses up its miss budget; then even the live PIN is refused.
    for (let i = 0; i < JOIN_LIMITS.pinMiss.max; i++) {
      const pin = String(100000 + i) === g.pin ? '999999' : String(100000 + i);
      const sock = await socket(srv.baseUrl, '/game');
      expect(await emitAck(sock, 'player:join', { pin, nickname: 'Guesser' })).toMatchObject({ ok: false, code: 'not_found' });
    }
    const late = await socket(srv.baseUrl, '/game');
    expect(await emitAck(late, 'player:join', { pin: g.pin, nickname: 'Late' })).toMatchObject({ ok: false, code: 'rate_limited' });

    const flood = await socket(srv.baseUrl, '/game');
    const acks = await Promise.all(Array.from({ length: 45 }, () => emitAck<{ ok: boolean; code?: string }>(flood, 'display:attach', { sessionId: g.sessionId })));
    expect(acks.filter((a) => a.ok).length).toBeLessThanOrEqual(30);
    expect(acks.filter((a) => !a.ok && a.code === 'rate_limited').length).toBeGreaterThanOrEqual(15);
  });
});

// ---------------------------------------------------------------------------
// Invite tokens never reach the request log
// ---------------------------------------------------------------------------

describe('log redaction', () => {
  const TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd'; // 43-char base64url, like real tokens

  it('redactPath removes invite tokens from paths and (percent-encoded) query strings', () => {
    const cases = [
      `/invite/${TOKEN}`,
      `/api/invites/${TOKEN}`,
      `/api/invites/${TOKEN}/redeem`,
      `/Invite/${TOKEN}`,
      `/api/Invites/${TOKEN}/redeem`,
      `/login?next=${encodeURIComponent(`/invite/${TOKEN}`)}`,
      `/register?next=%2finvite%2f${TOKEN}`,
      `/login?next=%252Finvite%252F${TOKEN}`,
      `/register?next=${encodeURIComponent(`/invite/${TOKEN}`)}&utm=x`,
      `/login?next=/invite/${TOKEN}#top`,
    ];
    for (const url of cases) {
      const out = redactPath(url);
      expect(out, url).not.toContain(TOKEN);
      expect(out, url).toContain('[redacted]');
    }
    expect(redactPath(`/register?next=${encodeURIComponent(`/invite/${TOKEN}`)}&utm=x`)).toMatch(/&utm=x$/);
    // Everything else is logged as is.
    for (const url of ['/api/quizzes/abc/invites', '/login?next=%2Fdashboard', '/api/health', '/join/123456']) expect(redactPath(url)).toBe(url);
  });

  it('request logs of SPA pages, invite API calls and sign-in redirects never contain the token', async () => {
    const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rally-dist-'));
    fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><title>Rally</title>');
    try {
      const srv = await server({ logRequests: true, clientDistDir: distDir });
      const info = vi.spyOn(logger, 'info');
      const anon = new HttpClient(srv.baseUrl);
      const encoded = encodeURIComponent(`/invite/${TOKEN}`);
      const requests: [string, string][] = [
        ['GET', `/login?next=${encoded}`],
        ['GET', `/register?next=${encoded}`],
        ['GET', `/invite/${TOKEN}`],
        ['GET', `/Invite/${TOKEN}`],
        ['GET', `/api/invites/${TOKEN}`],
        ['POST', `/api/Invites/${TOKEN}/redeem`],
      ];
      for (const [method, p] of requests) await anon.request(method, p);
      // 'finish' fires as the response is flushed; give the last one a moment.
      await new Promise((r) => setTimeout(r, 50));
      const logged = info.mock.calls.filter(([msg]) => msg === 'http').map(([, meta]) => String(meta?.path));
      expect(logged).toHaveLength(requests.length);
      for (const p of logged) expect(p).not.toContain(TOKEN);
      expect(logged[0]).toBe('/login?next=%2Finvite%2F[redacted]');
    } finally {
      fs.rmSync(distDir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Quiz duplication cannot be used to fill the disk
// ---------------------------------------------------------------------------

describe('duplication abuse', () => {
  it('limits duplicates to 10 per 10 minutes per account (429)', async () => {
    const srv = await server({ disableRateLimit: false });
    const owner = new HttpClient(srv.baseUrl);
    await register(owner, 'owner@sec.test', PASSWORDS.owner, 'Owner');
    const quiz = (await owner.post<{ quiz: QuizDraft }>('/api/quizzes', { title: 'Copy me' })).body.quiz;
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await owner.post(`/api/quizzes/${quiz.id}/duplicate`)).status);
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(201));
    expect(statuses[10]).toBe(429);
    expect((await owner.get('/api/quizzes')).body.quizzes).toHaveLength(11);
  });

  it('copied images count against the per-account storage quota; over it nothing is written (413)', async () => {
    const srv = await server({ mediaQuotaBytes: PNG_1x1.length * 3 });
    const owner = new HttpClient(srv.baseUrl);
    await register(owner, 'owner@sec.test', PASSWORDS.owner, 'Owner');
    const quiz = (await owner.post<{ quiz: QuizDraft }>('/api/quizzes', { title: 'Pictures' })).body.quiz;
    const a = await owner.upload(quiz.id, PNG_1x1, 'a.png');
    const b = await owner.upload(quiz.id, PNG_1x1, 'b.png');
    expect([a.status, b.status]).toEqual([201, 201]);
    const created = await owner.post(`/api/quizzes/${quiz.id}/questions`, { type: 'single' });
    const body = questionBody(created.body.question.revision);
    const withImages = { ...body, imageKey: b.body.key, imageAlt: 'b', options: [{ ...body.options[0], imageKey: a.body.key, imageAlt: 'a' }, body.options[1]] };
    expect((await owner.put(`/api/quizzes/${quiz.id}/questions/${created.body.question.id}`, withImages)).status).toBe(200);

    const uploads = path.join(srv.tmpDir, 'uploads');
    const dup = await owner.post(`/api/quizzes/${quiz.id}/duplicate`); // 2 more images: 4 > 3
    expect(dup.status).toBe(413);
    expect(dup.body.error.code).toBe('quota_exceeded');
    expect(fs.readdirSync(uploads)).toHaveLength(2);
    expect((await owner.get('/api/quizzes')).body.quizzes).toHaveLength(1);
    expect(all(srv.app.ctx.db, 'SELECT key FROM media')).toHaveLength(2);

    // Uploads share the same budget: one more fits, the next is refused before it is stored.
    expect((await owner.upload(quiz.id, PNG_1x1, 'c.png')).status).toBe(201);
    const over = await owner.upload(quiz.id, PNG_1x1, 'd.png');
    expect(over.status).toBe(413);
    expect(over.body.error.code).toBe('quota_exceeded');
    expect(fs.readdirSync(uploads)).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------
// Player data retention
// ---------------------------------------------------------------------------

describe('player data retention', () => {
  it('purging old games deletes their players, answers and score events too, even with foreign keys off', async () => {
    const srv = await server();
    const db = srv.app.ctx.db;
    const host = createUserDirect(db, 'host@sec.test', 'Host');
    const q = snapQuestion('single');
    const quiz = insertPublishedQuiz(db, host.userId, [q]);
    const DAY = 24 * 3600_000;

    function seedSession(status: string, endedAt: number | null, pin: string): string {
      const id = randomUUID();
      const now = Date.now();
      run(
        db,
        `INSERT INTO game_sessions (id, snapshot_id, quiz_id, host_id, pin, phase, status, created_at, updated_at, ended_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        quiz.snapshotId,
        quiz.quizId,
        host.userId,
        pin,
        status === 'active' ? 'LOBBY' : 'FINISHED',
        status,
        now,
        now,
        endedAt,
      );
      for (const nickname of ['Alice', 'Bob']) {
        const playerId = randomUUID();
        run(
          db,
          'INSERT INTO players (id, session_id, nickname, nickname_key, reconnect_token_hash, joined_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          playerId,
          id,
          nickname,
          nickname.toLowerCase(),
          sha256(randomUUID()),
          now,
          now,
        );
        run(
          db,
          `INSERT INTO answers (id, session_id, question_index, question_id, player_id, selected_option_ids, submission_id, received_at, response_ms)
           VALUES (?, ?, 0, ?, ?, '[]', ?, ?, 100)`,
          randomUUID(),
          id,
          q.id,
          playerId,
          randomUUID(),
          now,
        );
        run(
          db,
          "INSERT INTO score_events (id, session_id, player_id, question_index, question_id, delta, reason, created_at) VALUES (?, ?, ?, 0, ?, 0, 'incorrect', ?)",
          randomUUID(),
          id,
          playerId,
          q.id,
          now,
        );
      }
      return id;
    }
    const counts = (sessionId: string) =>
      one<Record<string, number>>(
        db,
        `SELECT (SELECT COUNT(*) FROM game_sessions WHERE id = ?1) AS sessions,
                (SELECT COUNT(*) FROM players WHERE session_id = ?1) AS players,
                (SELECT COUNT(*) FROM answers WHERE session_id = ?1) AS answers,
                (SELECT COUNT(*) FROM score_events WHERE session_id = ?1) AS events`,
        sessionId,
      );

    const old = seedSession('finished', Date.now() - 100 * DAY, '111111');
    const recent = seedSession('cancelled', Date.now() - DAY, '222222');
    const live = seedSession('active', null, '333333');

    // The sqlite3 CLI runs with foreign keys OFF; the purge must not rely on ON DELETE CASCADE.
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      expect(purgeEndedSessions(db, Date.now() - 90 * DAY)).toEqual({ sessions: 1, players: 2, answers: 2, scoreEvents: 2 });
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
    expect(counts(old)).toEqual({ sessions: 0, players: 0, answers: 0, events: 0 });
    expect(all(db, 'SELECT nickname FROM players WHERE session_id NOT IN (SELECT id FROM game_sessions)')).toEqual([]);
    expect(counts(recent)).toEqual({ sessions: 1, players: 2, answers: 2, events: 2 });
    expect(counts(live)).toEqual({ sessions: 1, players: 2, answers: 2, events: 2 });
  });
});
