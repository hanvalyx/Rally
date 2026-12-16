/**
 * Reconnection + restart resilience: player resume on a new socket, bad tokens,
 * host re-attach mid-question, and a full server restart on the same database.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io-client';
import { ApiClient, connectSocket, createUserDirect, emitAck, insertPublishedQuiz, sleep, snapQuestion, startTestServer, type TestServer } from './helpers.ts';
import { createApp, type RunningApp } from '../server/app.ts';
import { all, one, openDatabase, run } from '../server/db/db.ts';
import { JOIN_LIMITS } from '../server/game/joinGuard.ts';
import type { AppConfig } from '../server/config.ts';
import type {
  AnswerAck,
  DisplayView,
  GameView,
  HostView,
  PlayerJoinOk,
  PlayerView,
  SessionCreated,
  SessionResults,
  SessionStateMessage,
  SnapshotQuestion,
  SocketError,
} from '../shared/types.ts';

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const cleanups: (() => Promise<void> | void)[] = [];
const sockets: Socket[] = [];

afterEach(async () => {
  for (const s of sockets.splice(0)) s.close();
  for (const c of cleanups.splice(0).reverse()) await c();
});

function track<V extends GameView>(socket: Socket) {
  const msgs: SessionStateMessage<V>[] = [];
  const waiters = new Set<(m: SessionStateMessage<V>) => void>();
  socket.on('session_state', (m: SessionStateMessage<V>) => {
    msgs.push(m);
    for (const w of [...waiters]) w(m);
  });
  const next = (pred: (v: V, m: SessionStateMessage<V>) => boolean, timeoutMs = 5000): Promise<V> =>
    new Promise((resolve, reject) => {
      const w = (m: SessionStateMessage<V>) => {
        if (!pred(m.view, m)) return;
        clearTimeout(timer);
        waiters.delete(w);
        resolve(m.view);
      };
      const timer = setTimeout(() => {
        waiters.delete(w);
        reject(new Error(`timeout waiting for session_state (last: ${msgs.at(-1)?.event} / ${msgs.at(-1)?.view.phase})`));
      }, timeoutMs);
      waiters.add(w);
    });
  return {
    msgs,
    last: () => msgs.at(-1),
    until(pred: (v: V, m: SessionStateMessage<V>) => boolean, timeoutMs = 5000): Promise<V> {
      const cur = msgs.at(-1);
      if (cur && pred(cur.view, cur)) return Promise.resolve(cur.view);
      return next(pred, timeoutMs);
    },
  };
}

async function socketTo(baseUrl: string, cookie?: string) {
  const s = await connectSocket(baseUrl, '/game', cookie);
  sockets.push(s);
  return s;
}

async function attachHost(baseUrl: string, cookie: string, sessionId: string) {
  const sock = await socketTo(baseUrl, cookie);
  const state = track<HostView>(sock);
  expect(await emitAck(sock, 'host:attach', { sessionId })).toEqual({ ok: true });
  await state.until((v) => v.sessionId === sessionId);
  const action = (a: string) => emitAck<{ ok: true } | SocketError>(sock, 'host:action', { sessionId, action: a });
  return { sock, state, action };
}

interface PlayerHandle {
  sock: Socket;
  state: ReturnType<typeof track<PlayerView>>;
  playerId: string;
  token: string;
  answer(questionIndex: number, optionIds: string[], submissionId?: string): Promise<AnswerAck | SocketError>;
}

function playerHandle(sock: Socket, sessionId: string, playerId: string, token: string, state = track<PlayerView>(sock)): PlayerHandle {
  return {
    sock,
    state,
    playerId,
    token,
    answer: (questionIndex, optionIds, submissionId = randomUUID()) =>
      emitAck(sock, 'player:answer', { sessionId, questionIndex, optionIds, submissionId }),
  };
}

async function join(baseUrl: string, pin: string, sessionId: string, nickname: string): Promise<PlayerHandle> {
  const sock = await socketTo(baseUrl);
  const state = track<PlayerView>(sock);
  const ack = await emitAck<PlayerJoinOk | SocketError>(sock, 'player:join', { pin, nickname });
  if (!ack.ok) throw new Error(`join failed: ${ack.code}`);
  await state.until((v) => v.me.playerId === ack.playerId);
  return playerHandle(sock, sessionId, ack.playerId, ack.reconnectToken, state);
}

/** Resume an existing player on a brand-new socket. */
async function resume(baseUrl: string, sessionId: string, p: { playerId: string; token: string }): Promise<{ handle: PlayerHandle; view: PlayerView; event: string }> {
  const sock = await socketTo(baseUrl);
  const state = track<PlayerView>(sock);
  const ack = await emitAck(sock, 'player:resume', { sessionId, playerId: p.playerId, reconnectToken: p.token });
  expect(ack).toEqual({ ok: true, sessionId, playerId: p.playerId });
  const view = await state.until((v) => v.me.playerId === p.playerId);
  return { handle: playerHandle(sock, sessionId, p.playerId, p.token, state), view, event: state.last()!.event };
}

async function setup(questions: SnapshotQuestion[]) {
  const srv = await startTestServer();
  let closed = false;
  cleanups.push(async () => {
    if (!closed) await srv.close();
  });
  const db = srv.app.ctx.db;
  const host = createUserDirect(db, 'host@x.test', 'Host');
  const quiz = insertPublishedQuiz(db, host.userId, questions);
  const api = new ApiClient(srv.baseUrl);
  api.cookie = host.cookie;
  const res = await api.post<SessionCreated>(`/api/quizzes/${quiz.quizId}/sessions`, {});
  expect(res.status).toBe(201);
  return {
    srv,
    host,
    quiz,
    sessionId: res.body.sessionId,
    pin: res.body.pin,
    theme: res.body.theme,
    markClosed() {
      closed = true;
    },
  };
}

/** Stop boot 1 (keeping the DB) and boot a second app on it; both are cleaned up after the test. */
async function rebootOnce(g: Awaited<ReturnType<typeof setup>>, overrides: Partial<AppConfig> = {}): Promise<{ app: RunningApp; baseUrl: string }> {
  const tmpDir = g.srv.tmpDir;
  cleanups.unshift(() => fs.rmSync(tmpDir, { recursive: true, force: true })); // runs last
  g.markClosed();
  await g.srv.app.close();
  const boot = await restart(g.srv, overrides);
  cleanups.push(() => boot.app.close());
  return boot;
}

/** Boot a second app on the same DB file (simulated process restart). */
async function restart(srv: TestServer, overrides: Partial<AppConfig> = {}): Promise<{ app: RunningApp; baseUrl: string }> {
  const app = createApp({
    databasePath: path.join(srv.tmpDir, 'test.db'),
    uploadDir: path.join(srv.tmpDir, 'uploads'),
    clientDistDir: path.join(srv.tmpDir, 'no-client'),
    countdownMs: 50,
    disableRateLimit: true,
    logRequests: false,
    publicUrl: '',
    port: 0,
    ...overrides,
  });
  const port = await app.listen(0);
  return { app, baseUrl: `http://127.0.0.1:${port}` };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('player reconnection', () => {
  it('a player who disconnects resumes on a new socket with the same identity, score and answer', async () => {
    const q1 = snapQuestion('single');
    const q2 = snapQuestion('single');
    const g = await setup([q1, q2]);
    const host = await attachHost(g.srv.baseUrl, g.host.cookie, g.sessionId);
    const alice = await join(g.srv.baseUrl, g.pin, g.sessionId, 'Alice');
    await join(g.srv.baseUrl, g.pin, g.sessionId, 'Bob');

    await host.action('start');
    await alice.state.until((v) => v.phase === 'QUESTION_OPEN');
    await alice.answer(0, [q1.options[0].id]);
    await host.action('close');
    const rev = await alice.state.until((v) => v.phase === 'REVEAL');
    const scoreAfterQ1 = rev.me.score;
    expect(scoreAfterQ1).toBeGreaterThan(0);
    await host.action('show_leaderboard');
    await host.action('next');
    await alice.state.until((v) => v.phase === 'QUESTION_OPEN' && v.questionIndex === 1);
    const ack = await alice.answer(1, [q2.options[2].id]);
    expect(ack.ok).toBe(true);

    // Drop the connection (e.g. phone locked / page refresh).
    alice.sock.close();
    await host.state.until((v) => v.roster.find((r) => r.playerId === alice.playerId)?.connected === false);
    expect(host.state.last()!.event).toBe('roster_updated');
    expect(host.state.last()!.view.phase).toBe('QUESTION_OPEN'); // Bob has not answered: no auto-lock

    const resumed = await resume(g.srv.baseUrl, g.sessionId, alice);
    expect(resumed.event).toBe('session_reconnected');
    expect(resumed.view).toMatchObject({ phase: 'QUESTION_OPEN', questionIndex: 1 });
    expect(resumed.view.me).toMatchObject({ playerId: alice.playerId, nickname: 'Alice', score: scoreAfterQ1, rank: 1 });
    expect(resumed.view.myAnswer).toEqual({ optionIds: [q2.options[2].id], responseMs: ack.ok ? ack.responseMs : -1 });
    await host.state.until((v) => v.roster.find((r) => r.playerId === alice.playerId)?.connected === true);

    // The resumed socket is a fully working player binding.
    expect(await resumed.handle.answer(1, [q2.options[0].id])).toMatchObject({ ok: false, code: 'already_answered' });
    await host.action('close');
    expect((await resumed.handle.state.until((v) => v.phase === 'REVEAL')).result).toMatchObject({ answered: true, correct: false });
  });

  it('rejects bad tokens, unknown players and unknown sessions', async () => {
    const g = await setup([snapQuestion('single')]);
    const alice = await join(g.srv.baseUrl, g.pin, g.sessionId, 'Alice');
    const bob = await join(g.srv.baseUrl, g.pin, g.sessionId, 'Bob');
    const sock = await socketTo(g.srv.baseUrl);
    const tryResume = (payload: unknown) => emitAck(sock, 'player:resume', payload);

    expect(await tryResume({ sessionId: g.sessionId, playerId: alice.playerId, reconnectToken: 'x'.repeat(43) })).toMatchObject({ ok: false, code: 'unauthorized' });
    expect(await tryResume({ sessionId: g.sessionId, playerId: alice.playerId, reconnectToken: bob.token })).toMatchObject({ ok: false, code: 'unauthorized' });
    expect(await tryResume({ sessionId: g.sessionId, playerId: randomUUID(), reconnectToken: alice.token })).toMatchObject({ ok: false, code: 'unauthorized' });
    expect(await tryResume({ sessionId: randomUUID(), playerId: alice.playerId, reconnectToken: alice.token })).toMatchObject({ ok: false, code: 'not_found' });
    expect(await tryResume({ sessionId: g.sessionId, playerId: alice.playerId, reconnectToken: 'short' })).toMatchObject({ ok: false, code: 'invalid' });
    // A failed resume does not bind the socket as a player.
    expect(await emitAck(sock, 'player:answer', { sessionId: g.sessionId, questionIndex: 0, optionIds: ['abcdefgh'], submissionId: randomUUID() })).toMatchObject({
      ok: false,
      code: 'unauthorized',
    });
  });

  it('the host can re-attach mid-question from a new socket and keep control', async () => {
    const q = snapQuestion('single');
    const g = await setup([q]);
    const host1 = await attachHost(g.srv.baseUrl, g.host.cookie, g.sessionId);
    const alice = await join(g.srv.baseUrl, g.pin, g.sessionId, 'Alice');
    await join(g.srv.baseUrl, g.pin, g.sessionId, 'Bob');
    await host1.action('start');
    await alice.state.until((v) => v.phase === 'QUESTION_OPEN');
    await alice.answer(0, [q.options[0].id]);
    await host1.state.until((v) => v.answeredCount === 1);

    host1.sock.close();
    const host2 = await attachHost(g.srv.baseUrl, g.host.cookie, g.sessionId);
    const view = host2.state.last()!;
    expect(view.event).toBe('session_reconnected');
    expect(view.view).toMatchObject({ role: 'host', phase: 'QUESTION_OPEN', questionIndex: 0, answeredCount: 1, playerCount: 2 });
    expect(view.view.roster.map((r) => r.answered)).toEqual([true, false]);
    expect(await host2.action('close')).toEqual({ ok: true });
    await host2.state.until((v) => v.phase === 'REVEAL');
  });
});

describe('server restart', () => {
  it('restores active sessions from the database: players resume and the game continues to the finish', async () => {
    const q1 = snapQuestion('single');
    const q2 = snapQuestion('single', { points: 2000 });
    const q3 = snapQuestion('single');
    const g = await setup([q1, q2, q3]);
    const tmpDir = g.srv.tmpDir;
    cleanups.unshift(() => fs.rmSync(tmpDir, { recursive: true, force: true })); // runs last

    // ---- Boot 1: Q1 scored, Q2 open with Bob's answer in.
    let host = await attachHost(g.srv.baseUrl, g.host.cookie, g.sessionId);
    let alice = await join(g.srv.baseUrl, g.pin, g.sessionId, 'Alice');
    let bob = await join(g.srv.baseUrl, g.pin, g.sessionId, 'Bob');
    await host.action('start');
    await alice.state.until((v) => v.phase === 'QUESTION_OPEN');
    await alice.answer(0, [q1.options[0].id]);
    await host.action('close');
    const aliceQ1 = (await alice.state.until((v) => v.phase === 'REVEAL')).me.score;
    await host.action('show_leaderboard');
    await host.action('next');
    await bob.state.until((v) => v.phase === 'QUESTION_OPEN' && v.questionIndex === 1);
    const bobAck = await bob.answer(1, [q2.options[0].id]);
    expect(bobAck.ok).toBe(true);

    g.markClosed();
    await g.srv.app.close(); // keeps the DB file

    // ---- Boot 2 on the same database.
    const boot2 = await restart(g.srv);
    let app2Closed = false;
    cleanups.push(async () => {
      if (!app2Closed) await boot2.app.close();
    });
    expect(boot2.app.ctx.games.activeCount()).toBe(1);

    host = await attachHost(boot2.baseUrl, g.host.cookie, g.sessionId);
    expect(host.state.last()!.view).toMatchObject({ phase: 'QUESTION_OPEN', questionIndex: 1, answeredCount: 1, playerCount: 2, theme: g.theme });
    expect(host.state.last()!.view.roster.every((r) => !r.connected)).toBe(true);

    const a = await resume(boot2.baseUrl, g.sessionId, alice);
    expect(a.view.me).toMatchObject({ playerId: alice.playerId, score: aliceQ1, rank: 1 });
    expect(a.view.theme).toBe(g.theme);
    expect(a.view.myAnswer).toBeNull();
    alice = a.handle;
    const b = await resume(boot2.baseUrl, g.sessionId, bob);
    expect(b.view.myAnswer).toEqual({ optionIds: [q2.options[0].id], responseMs: bobAck.ok ? bobAck.responseMs : -1 });
    bob = b.handle;
    // Identities survive: the old nickname is still reserved.
    const probe = await socketTo(boot2.baseUrl);
    expect(await emitAck(probe, 'player:join', { pin: g.pin, nickname: 'ALICE' })).toMatchObject({ ok: false, code: 'nickname_taken' });

    await alice.answer(1, [q2.options[1].id]); // both connected players answered → auto-lock
    await host.state.until((v) => v.phase === 'REVEAL' && v.questionIndex === 1);
    await host.action('show_leaderboard');
    const lb2 = await host.state.until((v) => v.phase === 'LEADERBOARD');
    // Q2 is worth 2000, so Bob overtakes Alice: rank movement uses last_rank persisted before the restart.
    expect(lb2.standings!.map((e) => [e.nickname, e.rank, e.previousRank])).toEqual([
      ['Bob', 1, 2],
      ['Alice', 2, 1],
    ]);
    await host.action('next');
    await alice.state.until((v) => v.phase === 'QUESTION_OPEN' && v.questionIndex === 2);

    // ---- Boot 3: the server was down past Q3's deadline → restore locks immediately.
    app2Closed = true;
    await boot2.app.close();
    const db = openDatabase(path.join(tmpDir, 'test.db'));
    run(db, 'UPDATE game_sessions SET deadline = ?, question_opened_at = ? WHERE id = ?', Date.now() - 10_000, Date.now() - 30_000, g.sessionId);
    db.close();

    const boot3 = await restart(g.srv);
    let app3Closed = false;
    cleanups.push(async () => {
      if (!app3Closed) await boot3.app.close();
    });
    host = await attachHost(boot3.baseUrl, g.host.cookie, g.sessionId);
    expect(host.state.last()!.view).toMatchObject({ phase: 'REVEAL', questionIndex: 2 });
    const reasons = all<{ reason: string }>(boot3.app.ctx.db, 'SELECT reason FROM score_events WHERE session_id = ? AND question_index = 2', g.sessionId);
    expect(reasons.map((r) => r.reason)).toEqual(['no_answer', 'no_answer']);
    await host.action('show_leaderboard');
    const lb3 = await host.state.until((v) => v.phase === 'LEADERBOARD');

    // ---- Boot 4 during LEADERBOARD: previousRank / lastPoints are rebuilt from score_events.
    app3Closed = true;
    await boot3.app.close();
    const boot4 = await restart(g.srv);
    cleanups.push(() => boot4.app.close());
    host = await attachHost(boot4.baseUrl, g.host.cookie, g.sessionId);
    const lb4 = host.state.last()!.view;
    expect(lb4.phase).toBe('LEADERBOARD');
    expect(lb4.standings).toEqual(lb3.standings);
    expect(lb4.standings!.map((e) => [e.nickname, e.rank, e.previousRank, e.lastPoints])).toEqual([
      ['Bob', 1, 1, 0],
      ['Alice', 2, 2, 0],
    ]);

    alice = (await resume(boot4.baseUrl, g.sessionId, alice)).handle;
    expect(alice.state.last()!.view.me).toMatchObject({ rank: 2, previousRank: 2 });
    expect(await host.action('finish')).toEqual({ ok: true });
    const fin = await host.state.until((v) => v.phase === 'FINISHED');
    expect(fin.podium!.map((e) => e.nickname)).toEqual(['Bob', 'Alice']);
    const aliceFin = await alice.state.until((v) => v.phase === 'FINISHED');
    expect(aliceFin.me.score).toBe(fin.standings!.find((e) => e.playerId === alice.playerId)!.score);
    expect(aliceFin.me.score).toBe(aliceQ1);
    expect(boot4.app.ctx.games.activeCount()).toBe(0);
  }, 25_000);

  it('after a restart, the first returning player answering does not lock out players still reconnecting', async () => {
    const q = snapQuestion('single', { durationSec: 30 });
    const g = await setup([q]);
    const host1 = await attachHost(g.srv.baseUrl, g.host.cookie, g.sessionId);
    const alice = await join(g.srv.baseUrl, g.pin, g.sessionId, 'Alice');
    const bob = await join(g.srv.baseUrl, g.pin, g.sessionId, 'Bob');
    await host1.action('start');
    await alice.state.until((v) => v.phase === 'QUESTION_OPEN');

    const boot = await rebootOnce(g);
    const host = await attachHost(boot.baseUrl, g.host.cookie, g.sessionId);
    const a = (await resume(boot.baseUrl, g.sessionId, alice)).handle;
    expect(await a.answer(0, [q.options[0].id])).toMatchObject({ ok: true });
    await host.state.until((v) => v.answeredCount === 1);
    expect(host.state.last()!.view.phase).toBe('QUESTION_OPEN'); // Bob is still within the reconnect grace

    await sleep(300); // Bob's phone comes back a little later
    const b = await resume(boot.baseUrl, g.sessionId, bob);
    expect(b.view.phase).toBe('QUESTION_OPEN');
    expect(await b.handle.answer(0, [q.options[0].id])).toMatchObject({ ok: true });
    const rev = await host.state.until((v) => v.phase === 'REVEAL');
    expect(rev.reveal).toMatchObject({ answeredCount: 2, correctCount: 2 });
  });

  it('previousRank after a kick is the same live, in the results API and after a restart', async () => {
    const q1 = snapQuestion('single', { durationSec: 20, points: 1000 });
    const q2 = snapQuestion('single');
    const q3 = snapQuestion('single');
    const g = await setup([q1, q2, q3]);
    const host = await attachHost(g.srv.baseUrl, g.host.cookie, g.sessionId);
    const alice = await join(g.srv.baseUrl, g.pin, g.sessionId, 'Alice');
    const kim = await join(g.srv.baseUrl, g.pin, g.sessionId, 'Kim');
    await join(g.srv.baseUrl, g.pin, g.sessionId, 'Bob');
    await host.action('start');
    const open = await host.state.until((v) => v.phase === 'QUESTION_OPEN');
    const openedAt = open.deadline! - 20_000;
    const games = g.srv.app.ctx.games;
    const realClock = games.clock;
    games.clock = { now: () => openedAt + 1_000 };
    await alice.answer(0, [q1.options[0].id]); // 975
    games.clock = { now: () => openedAt + 10_000 };
    await kim.answer(0, [q1.options[0].id]); // 750
    games.clock = realClock;
    await host.action('close');
    await host.state.until((v) => v.phase === 'REVEAL');
    await host.action('show_leaderboard');
    const lb1 = await host.state.until((v) => v.phase === 'LEADERBOARD');
    expect(lb1.standings!.map((e) => [e.nickname, e.rank])).toEqual([
      ['Alice', 1],
      ['Kim', 2],
      ['Bob', 3],
    ]);

    expect(await emitAck(host.sock, 'host:kick', { sessionId: g.sessionId, playerId: kim.playerId })).toEqual({ ok: true });
    await host.action('next');
    await host.state.until((v) => v.phase === 'QUESTION_OPEN' && v.questionIndex === 1);
    await host.action('close');
    await host.state.until((v) => v.phase === 'REVEAL' && v.questionIndex === 1);
    await host.action('show_leaderboard');
    const live = await host.state.until((v) => v.phase === 'LEADERBOARD' && v.questionIndex === 1);
    const pick = (entries: { nickname: string; rank: number; previousRank: number | null }[]) => entries.map((e) => [e.nickname, e.rank, e.previousRank]);
    const expected = [
      ['Alice', 1, 1],
      ['Bob', 2, 3], // Bob was shown 3rd after Q1: "up 1 place"
    ];
    expect(pick(live.standings!)).toEqual(expected);

    const api = new ApiClient(g.srv.baseUrl);
    api.cookie = g.host.cookie;
    const results = await api.get<SessionResults>(`/api/sessions/${g.sessionId}/results`);
    expect(pick(results.body.standings)).toEqual(expected);

    const boot = await rebootOnce(g);
    const host2 = await attachHost(boot.baseUrl, g.host.cookie, g.sessionId);
    expect(pick(host2.state.last()!.view.standings!)).toEqual(expected);
  });

  it('player:resume on an ended session checks the token before hydrating it; repeated attaches reuse one hydration', async () => {
    const q = snapQuestion('single');
    const g = await setup([q]);
    const host = await attachHost(g.srv.baseUrl, g.host.cookie, g.sessionId);
    const alice = await join(g.srv.baseUrl, g.pin, g.sessionId, 'Alice');
    await host.action('start');
    await alice.state.until((v) => v.phase === 'QUESTION_OPEN');
    await alice.answer(0, [q.options[0].id]);
    await host.state.until((v) => v.phase === 'REVEAL');
    await host.action('show_leaderboard');
    await host.action('finish');
    await host.state.until((v) => v.phase === 'FINISHED');

    const boot = await rebootOnce(g); // the ended session is no longer in memory
    const games = boot.app.ctx.games;
    expect(games.get(g.sessionId)).toBeUndefined();
    const hydrate = vi.spyOn(games as any, 'hydrate');

    const sock = await socketTo(boot.baseUrl);
    for (let i = 0; i < 30; i++) {
      const bad = i % 2 === 0 ? { playerId: alice.playerId, reconnectToken: 'x'.repeat(43) } : { playerId: randomUUID(), reconnectToken: alice.token };
      expect(await emitAck(sock, 'player:resume', { sessionId: g.sessionId, ...bad })).toMatchObject({ ok: false, code: 'unauthorized' });
    }
    expect(hydrate).toHaveBeenCalledTimes(0);

    const display = await socketTo(boot.baseUrl);
    const displayState = track<DisplayView>(display);
    for (let i = 0; i < 30; i++) expect(await emitAck(display, 'display:attach', { sessionId: g.sessionId })).toEqual({ ok: true });
    expect((await displayState.until((v) => v.phase === 'FINISHED')).podium!.map((e) => e.nickname)).toEqual(['Alice']);
    expect(hydrate).toHaveBeenCalledTimes(1);

    const back = await resume(boot.baseUrl, g.sessionId, alice);
    expect(back.view).toMatchObject({ phase: 'FINISHED', me: { playerId: alice.playerId, rank: 1 } });
    expect(hydrate).toHaveBeenCalledTimes(1);
  });

  it('restore expires stale lobbies and idle games without hydrating them, and caps sessions per host', async () => {
    const g = await setup([snapQuestion('single')]);
    const tmpDir = g.srv.tmpDir;
    cleanups.unshift(() => fs.rmSync(tmpDir, { recursive: true, force: true })); // runs last
    g.markClosed();
    await g.srv.app.close();

    const db = openDatabase(path.join(tmpDir, 'test.db'));
    const { snapshot_id: snapshotId } = one<{ snapshot_id: string }>(db, 'SELECT snapshot_id FROM game_sessions WHERE id = ?', g.sessionId)!;
    const other = createUserDirect(db, 'other@x.test', 'Other');
    const now = Date.now();
    const H = 3600_000;
    let pin = 100100;
    const insert = (hostId: string, phase: string, updatedAt: number, startedAt: number | null = null) => {
      const id = randomUUID();
      run(
        db,
        `INSERT INTO game_sessions (id, snapshot_id, quiz_id, host_id, pin, phase, status, current_index, join_locked, created_at, updated_at, started_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', ?, 0, ?, ?, ?)`,
        id,
        snapshotId,
        g.quiz.quizId,
        hostId,
        String(pin++),
        phase,
        phase === 'LOBBY' ? -1 : 0,
        updatedAt,
        updatedAt,
        startedAt,
      );
      return id;
    };
    const staleLobbies = [insert(g.host.userId, 'LOBBY', now - 3 * H), insert(g.host.userId, 'LOBBY', now - 5 * H)];
    // Old lobby row, but a player joined 10 minutes ago: people are waiting in it → kept.
    const waitingLobby = insert(g.host.userId, 'LOBBY', now - 3 * H);
    run(
      db,
      `INSERT INTO players (id, session_id, nickname, nickname_key, reconnect_token_hash, total_score, kicked, joined_at, last_seen_at)
       VALUES (?, ?, 'Early', 'early', ?, 0, 0, ?, ?)`,
      randomUUID(),
      waitingLobby,
      'f'.repeat(64),
      now - 10 * 60_000,
      now - 10 * 60_000,
    );
    const idleGame = insert(g.host.userId, 'LEADERBOARD', now - 7 * H, now - 8 * H); // past SESSION_IDLE_HOURS (6)
    // Another host with 6 fresh lobbies: only the 5 most recent are restored.
    const otherLobbies = Array.from({ length: 6 }, (_, i) => insert(other.userId, 'LOBBY', now - (6 - i) * 60_000));
    db.close();

    const boot = await restart(g.srv);
    cleanups.push(() => boot.app.close());
    const games = boot.app.ctx.games;
    const status = (id: string) => one<{ status: string; phase: string; ended_at: number | null }>(boot.app.ctx.db, 'SELECT status, phase, ended_at FROM game_sessions WHERE id = ?', id)!;

    for (const id of [...staleLobbies, idleGame, otherLobbies[0]]) {
      expect(status(id)).toMatchObject({ status: 'expired', phase: 'CANCELLED' });
      expect(status(id).ended_at).toBeGreaterThanOrEqual(now);
      expect(games.get(id)).toBeUndefined();
    }
    for (const id of [g.sessionId, waitingLobby, ...otherLobbies.slice(1)]) {
      expect(status(id).status).toBe('active');
      expect(games.get(id)?.phase).toBe('LOBBY');
    }
    // Rows written without a theme (as before migration 004) restore with the column default.
    expect(games.get(g.sessionId)?.theme).toBe(g.theme);
    expect(new Set([waitingLobby, ...otherLobbies.slice(1)].map((id) => games.get(id)?.theme))).toEqual(new Set(['classic']));
    expect(games.activeCount()).toBe(7);
    expect(games.activeForHost(other.userId)).toHaveLength(5);
    // Every restored session of one snapshot shares a single parsed copy.
    expect(new Set(otherLobbies.slice(1).map((id) => games.get(id)!.snapshot)).size).toBe(1);
  });

  it('after a restart, lookups of a game that ended before it still do not count as PIN guesses', async () => {
    const g = await setup([snapQuestion('single')]);
    const host = await attachHost(g.srv.baseUrl, g.host.cookie, g.sessionId);
    await host.action('cancel');
    await host.state.until((v) => v.phase === 'CANCELLED');

    const boot = await rebootOnce(g, { disableRateLimit: false });
    const budget = JOIN_LIMITS.pinMiss.max;
    const phone = new ApiClient(boot.baseUrl);
    for (let i = 0; i < budget + 5; i++) expect((await phone.get(`/api/join/${g.pin}`)).status).toBe(404);

    // The miss budget is untouched: exactly `budget` unknown PINs are answered before the 429.
    const unknown = Array.from({ length: budget + 2 }, (_, i) => String(100000 + i)).filter((p) => p !== g.pin);
    for (let i = 0; i < budget; i++) expect((await phone.get(`/api/join/${unknown[i]}`)).status).toBe(404);
    expect((await phone.get(`/api/join/${unknown[budget]}`)).status).toBe(429);
  });
});
