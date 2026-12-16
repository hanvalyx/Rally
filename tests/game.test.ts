/**
 * Live game engine integration tests: full flow, answer rules, secrecy before reveal,
 * host authorization, kick, join lock, leaderboard movement, pause/resume, cancel.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { io as ioClient, type Socket } from 'socket.io-client';
import {
  ApiClient,
  connectSocket,
  createUserDirect,
  emitAck,
  insertPublishedQuiz,
  sleep,
  snapQuestion,
  startTestServer,
  waitFor,
  type TestServer,
} from './helpers.ts';
import { all, one } from '../server/db/db.ts';
import { logger } from '../server/lib/log.ts';
import { forwardedClientIp, JOIN_LIMITS } from '../server/game/joinGuard.ts';
import { ANSWER_GRACE_MS } from '../shared/constants.ts';
import type {
  AnswerAck,
  DisplayView,
  GameView,
  HostView,
  PlayerJoinOk,
  PlayerView,
  SessionCreated,
  SessionStateMessage,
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
  for (const s of sockets.splice(0)) s.close();
  for (const srv of servers.splice(0)) await srv.close();
});

/** Records every 'session_state' for a socket and waits on the latest view. */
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
    next,
    /** Resolves with the latest view if it already matches, otherwise waits for one that does. */
    until(pred: (v: V, m: SessionStateMessage<V>) => boolean, timeoutMs = 5000): Promise<V> {
      const cur = msgs.at(-1);
      if (cur && pred(cur.view, cur)) return Promise.resolve(cur.view);
      return next(pred, timeoutMs);
    },
  };
}

async function setupGame(questions: SnapshotQuestion[], overrides: Partial<AppConfig> = {}) {
  const srv = await startTestServer(overrides);
  servers.push(srv);
  const db = srv.app.ctx.db;
  const host = createUserDirect(db, 'host@x.test', 'Host');
  const quiz = insertPublishedQuiz(db, host.userId, questions, 'Team Trivia');
  const api = new ApiClient(srv.baseUrl);
  api.cookie = host.cookie;
  const created = await api.post<SessionCreated>(`/api/quizzes/${quiz.quizId}/sessions`, {});
  expect(created.status).toBe(201);
  const { sessionId, pin, theme } = created.body;

  const hostSock = await connectSocket(srv.baseUrl, '/game', host.cookie);
  sockets.push(hostSock);
  const hostState = track<HostView>(hostSock);
  expect(await emitAck(hostSock, 'host:attach', { sessionId })).toEqual({ ok: true });
  await hostState.until((v) => v.phase === 'LOBBY');

  const action = (a: string) => emitAck<{ ok: true } | SocketError>(hostSock, 'host:action', { sessionId, action: a });

  async function joinPlayer(nickname: string) {
    const sock = await connectSocket(srv.baseUrl, '/game');
    sockets.push(sock);
    const state = track<PlayerView>(sock);
    const ack = await emitAck<PlayerJoinOk | SocketError>(sock, 'player:join', { pin, nickname });
    if (!ack.ok) throw new Error(`join failed: ${ack.code}`);
    await state.until((v) => v.me.playerId === ack.playerId);
    const answer = (questionIndex: number, optionIds: string[], submissionId: string = randomUUID()) =>
      emitAck<AnswerAck | SocketError>(sock, 'player:answer', { sessionId, questionIndex, optionIds, submissionId });
    return { sock, state, playerId: ack.playerId, token: ack.reconnectToken, answer };
  }

  async function attachDisplay() {
    const sock = await connectSocket(srv.baseUrl, '/game');
    sockets.push(sock);
    const state = track<DisplayView>(sock);
    expect(await emitAck(sock, 'display:attach', { sessionId })).toEqual({ ok: true });
    await state.until((v) => v.sessionId === sessionId);
    return { sock, state };
  }

  return { srv, db, host, quiz, api, sessionId, pin, theme, hostSock, hostState, action, joinPlayer, attachDisplay };
}

/** A '/game' socket whose handshake carries an X-Forwarded-For header (a client behind a proxy). */
function connectFrom(baseUrl: string, xForwardedFor?: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = ioClient(`${baseUrl}/game`, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      extraHeaders: xForwardedFor ? { 'x-forwarded-for': xForwardedFor } : {},
    });
    sockets.push(socket);
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

/** Recursively collect every object key in a payload. */
function deepKeys(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const v of value) deepKeys(v, out);
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      out.add(k);
      deepKeys(v, out);
    }
  }
  return out;
}

const REVEALED = ['REVEAL', 'LEADERBOARD', 'FINISHED'];

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('live game flow', () => {
  it('runs lobby → countdown → open → answer → lock → reveal → leaderboard → next … → finished with podium, never leaking answers early', async () => {
    const q1 = snapQuestion('single', { options: ['Red', 'Blue', 'Green', 'Gold'], correct: [0] });
    const q2 = snapQuestion('multi', { options: ['A', 'B', 'C', 'D'], correct: [0, 2], points: 2000 });
    const q3 = snapQuestion('poll', { options: ['Yes', 'No'] });
    const g = await setupGame([q1, q2, q3]);
    const display = await g.attachDisplay();
    const alice = await g.joinPlayer('Alice');
    const bob = await g.joinPlayer('Bob');
    const carol = await g.joinPlayer('Carol');
    const acks: unknown[] = [];

    const lobby = await g.hostState.until((v) => v.roster.length === 3);
    expect(lobby).toMatchObject({ role: 'host', phase: 'LOBBY', questionIndex: -1, totalQuestions: 3, quizTitle: 'Team Trivia', pin: g.pin });
    expect(lobby.joinUrl).toMatch(new RegExp(`/join/${g.pin}$`));
    // Everyone sees the game's theme (the one stored when it was created).
    expect([lobby.theme, display.state.last()!.view.theme, alice.state.last()!.view.theme]).toEqual([g.theme, g.theme, g.theme]);
    expect(lobby.roster.map((r) => [r.nickname, r.connected, r.score])).toEqual([
      ['Alice', true, 0],
      ['Bob', true, 0],
      ['Carol', true, 0],
    ]);
    expect((await display.state.until((v) => v.playerCount === 3)).role).toBe('display');

    // ---- Question 1 (host closes early)
    const countdown = g.hostState.next((v) => v.phase === 'COUNTDOWN');
    expect(await g.action('start')).toEqual({ ok: true });
    const cd = await countdown;
    expect(cd.questionIndex).toBe(0);
    expect(cd.countdownEndsAt).toBeGreaterThan(0);
    expect(cd.question?.prompt).toBe(q1.prompt);
    expect(cd.question?.options).toEqual([]); // prompt only during the countdown

    const open1 = await alice.state.until((v) => v.phase === 'QUESTION_OPEN');
    const last = alice.state.last()!;
    expect(open1.question!.options.map((o) => o.text)).toEqual(['Red', 'Blue', 'Green', 'Gold']);
    expect(open1.deadline! - last.serverNow).toBeGreaterThan(19_000);
    expect(open1.deadline! - last.serverNow).toBeLessThanOrEqual(20_000);

    const a1 = await alice.answer(0, [q1.options[0].id]);
    acks.push(a1);
    expect(a1).toMatchObject({ ok: true, questionIndex: 0, optionIds: [q1.options[0].id], duplicate: false });
    expect(Object.keys(a1).sort()).toEqual(['duplicate', 'ok', 'optionIds', 'questionIndex', 'responseMs']);
    acks.push(await bob.answer(0, [q1.options[1].id]));
    const counted = await g.hostState.until((v) => v.answeredCount === 2);
    expect(counted.roster.find((r) => r.nickname === 'Alice')!.answered).toBe(true);
    expect(counted.roster.find((r) => r.nickname === 'Carol')!.answered).toBe(false);
    await display.state.until((v) => v.answeredCount === 2);

    expect(await g.action('close')).toEqual({ ok: true });
    const rev1 = await alice.state.until((v) => v.phase === 'REVEAL');
    // ANSWER_LOCKED is broadcast first (question_closed) but keeps the new points hidden until REVEAL.
    const locked = alice.state.msgs.find((m) => m.view.phase === 'ANSWER_LOCKED');
    expect(locked?.event).toBe('question_closed');
    expect(locked!.view.me.score).toBe(0);
    expect(locked!.view.result).toBeNull();
    expect(alice.state.last()!.event).toBe('answer_revealed');
    expect(rev1.myAnswer!.optionIds).toEqual([q1.options[0].id]);
    expect(rev1.myAnswer!.responseMs).toBe(a1.ok ? a1.responseMs : -1);
    expect(rev1.result).toMatchObject({ correct: true, answered: true, correctOptionIds: [q1.options[0].id] });
    expect(rev1.result!.pointsAwarded).toBeGreaterThan(900);
    expect(rev1.result!.pointsAwarded).toBeLessThanOrEqual(1000);
    expect(rev1.me.score).toBe(rev1.result!.pointsAwarded);
    expect((await bob.state.until((v) => v.phase === 'REVEAL')).result).toMatchObject({ correct: false, answered: true, pointsAwarded: 0 });
    expect((await carol.state.until((v) => v.phase === 'REVEAL')).result).toMatchObject({ correct: false, answered: false, pointsAwarded: 0 });
    const hostRev = await g.hostState.until((v) => v.phase === 'REVEAL');
    expect(hostRev.reveal).toEqual({
      correctOptionIds: [q1.options[0].id],
      explanation: '',
      counts: { [q1.options[0].id]: 1, [q1.options[1].id]: 1, [q1.options[2].id]: 0, [q1.options[3].id]: 0 },
      answeredCount: 2,
      correctCount: 1,
      partialCount: 0,
    });
    expect(hostRev.leaderboard).toBeNull();
    expect(g.hostState.msgs.some((m) => m.event === 'question_closed')).toBe(true);

    // The leaderboard can never be skipped.
    expect(await g.action('next')).toMatchObject({ ok: false, code: 'wrong_phase' });
    expect(await g.action('finish')).toMatchObject({ ok: false, code: 'wrong_phase' });

    expect(await g.action('show_leaderboard')).toEqual({ ok: true });
    const lb1 = await g.hostState.until((v) => v.phase === 'LEADERBOARD');
    expect(lb1.leaderboard!.map((e) => [e.nickname, e.rank, e.previousRank])).toEqual([
      ['Alice', 1, null],
      ['Bob', 2, null],
      ['Carol', 2, null],
    ]);
    expect(lb1.standings).toHaveLength(3);
    const aliceLb1 = await alice.state.until((v) => v.phase === 'LEADERBOARD');
    expect(aliceLb1.me.rank).toBe(1);
    expect(aliceLb1.leaderboardTop).toHaveLength(3);
    expect((await display.state.until((v) => v.phase === 'LEADERBOARD')).leaderboard).toHaveLength(3);

    // ---- Question 2 (multi, 2000 pts; everyone answers → auto-lock)
    expect(await g.action('next')).toEqual({ ok: true });
    await bob.state.until((v) => v.phase === 'QUESTION_OPEN' && v.questionIndex === 1);
    const [o1, , o3] = q2.options.map((o) => o.id);
    acks.push(await bob.answer(1, [o1, o3]));
    acks.push(await carol.answer(1, [o3, o1]));
    acks.push(await alice.answer(1, [o1])); // 1 of 2 correct, no wrong pick → partial credit
    const rev2 = await g.hostState.until((v) => v.phase === 'REVEAL' && v.questionIndex === 1);
    expect(rev2.reveal).toMatchObject({ answeredCount: 3, correctCount: 2, partialCount: 1 });
    expect([...rev2.reveal!.correctOptionIds].sort()).toEqual([o1, o3].sort());
    const aliceRev2 = await alice.state.until((v) => v.phase === 'REVEAL' && v.questionIndex === 1);
    expect(aliceRev2.result).toMatchObject({ correct: false, outcome: 'partial', accuracy: 0.5, correctSelected: 1, correctTotal: 2, wrongSelected: 0, answered: true });
    // Partial credit is always below the slowest full-credit score (2000 × 0.5).
    expect(aliceRev2.result!.pointsAwarded).toBeGreaterThan(0);
    expect(aliceRev2.result!.pointsAwarded).toBeLessThan(1000);

    await g.action('show_leaderboard');
    const lb2 = await g.hostState.until((v) => v.phase === 'LEADERBOARD' && v.questionIndex === 1);
    const byName = Object.fromEntries(lb2.standings!.map((e) => [e.nickname, e]));
    expect(byName.Alice).toMatchObject({ rank: 3, previousRank: 1, lastPoints: aliceRev2.result!.pointsAwarded, streak: 0 });
    expect(byName.Bob.streak).toBe(1);
    expect(byName.Bob.previousRank).toBe(2);
    expect(byName.Carol.previousRank).toBe(2);
    expect(byName.Bob.lastPoints).toBeGreaterThan(1000);
    expect([byName.Bob.rank, byName.Carol.rank].sort()).toEqual(byName.Bob.score === byName.Carol.score ? [1, 1] : [1, 2]);
    const bobLb2 = await bob.state.until((v) => v.phase === 'LEADERBOARD' && v.questionIndex === 1);
    expect(bobLb2.me.previousRank).toBe(2);
    expect(bobLb2.me.rank).toBe(byName.Bob.rank);

    // ---- Question 3 (poll; auto-lock; unscored)
    await g.action('next');
    await carol.state.until((v) => v.phase === 'QUESTION_OPEN' && v.questionIndex === 2);
    expect(carol.state.last()!.view.question!.scored).toBe(false);
    for (const p of [alice, bob, carol]) acks.push(await p.answer(2, [q3.options[0].id]));
    const rev3 = await alice.state.until((v) => v.phase === 'REVEAL' && v.questionIndex === 2);
    expect(rev3.result).toMatchObject({ correct: null, answered: true, pointsAwarded: 0, correctOptionIds: [] });
    await g.action('show_leaderboard');
    await g.hostState.until((v) => v.phase === 'LEADERBOARD' && v.questionIndex === 2);

    // No more questions: next is rejected, finish ends the game.
    expect(await g.action('next')).toMatchObject({ ok: false, code: 'wrong_phase' });
    expect(await g.action('finish')).toEqual({ ok: true });
    const fin = await g.hostState.until((v) => v.phase === 'FINISHED');
    expect(fin.podium!.map((e) => e.nickname)).toEqual(fin.standings!.slice(0, 3).map((e) => e.nickname));
    expect(fin.podium!.every((e) => e.rank <= 3)).toBe(true);
    const dispFin = await display.state.until((v) => v.phase === 'FINISHED');
    expect(dispFin.podium).toHaveLength(3);
    expect((await carol.state.until((v) => v.phase === 'FINISHED')).leaderboardTop).toHaveLength(3);
    expect(g.hostState.last()!.event).toBe('game_finished');

    // Persistence: terminal status, 9 score events with the right reasons, PIN released.
    const row = one<{ status: string; phase: string; ended_at: number | null }>(g.db, 'SELECT status, phase, ended_at FROM game_sessions WHERE id = ?', g.sessionId)!;
    expect(row).toMatchObject({ status: 'finished', phase: 'FINISHED' });
    expect(row.ended_at).toBeGreaterThan(0);
    const events = all<{ question_index: number; reason: string; player_id: string }>(
      g.db,
      'SELECT question_index, reason, player_id FROM score_events WHERE session_id = ?',
      g.sessionId,
    );
    expect(events).toHaveLength(9);
    expect(events.find((e) => e.question_index === 0 && e.player_id === carol.playerId)!.reason).toBe('no_answer');
    expect(events.find((e) => e.question_index === 0 && e.player_id === alice.playerId)!.reason).toBe('correct');
    expect(events.find((e) => e.question_index === 1 && e.player_id === alice.playerId)!.reason).toBe('partial');
    expect(events.filter((e) => e.question_index === 2).every((e) => e.reason === 'poll')).toBe(true);
    const aliceQ2 = one<{ is_correct: number; accuracy: number; awarded_points: number }>(
      g.db,
      'SELECT is_correct, accuracy, awarded_points FROM answers WHERE session_id = ? AND player_id = ? AND question_index = 1',
      g.sessionId,
      alice.playerId,
    )!;
    expect(aliceQ2).toEqual({ is_correct: 0, accuracy: 0.5, awarded_points: aliceRev2.result!.pointsAwarded });
    expect(one<{ accuracy: number | null }>(g.db, 'SELECT accuracy FROM answers WHERE session_id = ? AND player_id = ? AND question_index = 2', g.sessionId, alice.playerId)).toEqual({
      accuracy: null, // polls carry no accuracy
    });
    const totals = all<{ id: string; total_score: number }>(g.db, 'SELECT id, total_score FROM players WHERE session_id = ?', g.sessionId);
    for (const t of totals) expect(t.total_score).toBe(fin.standings!.find((e) => e.playerId === t.id)!.score);
    expect(g.srv.app.ctx.games.activeCount()).toBe(0);
    expect((await g.api.get(`/api/join/${g.pin}`)).status).toBe(404);

    // Secrecy: no player/display payload or ack carries correctness before REVEAL,
    // and players never receive host/display-only answer_submitted pushes.
    const playerMsgs = [alice, bob, carol].flatMap((p) => p.state.msgs);
    for (const m of [...playerMsgs, ...display.state.msgs]) {
      if (REVEALED.includes(m.view.phase)) continue;
      const keys = deepKeys(m);
      expect(keys.has('isCorrect'), `${m.event}/${m.view.phase}`).toBe(false);
      expect(keys.has('correctOptionIds'), `${m.event}/${m.view.phase}`).toBe(false);
    }
    for (const a of acks) expect(deepKeys(a).has('isCorrect') || deepKeys(a).has('correct')).toBe(false);
    // Results, partial credit and streak / rank feedback also wait for the reveal.
    for (const m of playerMsgs) {
      if (REVEALED.includes(m.view.phase)) continue;
      expect(m.view.feedback, `${m.event}/${m.view.phase}`).toBeNull();
      const keys = deepKeys(m);
      for (const k of ['outcome', 'accuracy', 'streak', 'correctSelected']) expect(keys.has(k), `${k} in ${m.event}/${m.view.phase}`).toBe(false);
    }
    expect(playerMsgs.some((m) => m.event === 'answer_submitted')).toBe(false);
    expect(display.state.msgs.some((m) => m.event === 'answer_submitted')).toBe(true);
  });

  it('podium includes every player tied into ranks 1-3 who scored, and nobody with 0 points', async () => {
    const q = snapQuestion('single', { durationSec: 10, points: 1000 });
    const g = await setupGame([q]);
    const [ana, ben, cid] = [await g.joinPlayer('Ana'), await g.joinPlayer('Ben'), await g.joinPlayer('Cid')];
    await g.joinPlayer('Dee');
    await g.joinPlayer('Eve');
    await g.action('start');
    const open = await ana.state.until((v) => v.phase === 'QUESTION_OPEN');
    const games = g.srv.app.ctx.games;
    const realClock = games.clock;
    games.clock = { now: () => open.deadline! + ANSWER_GRACE_MS - 50 }; // clamped to the deadline: exactly 500 each
    expect(await ana.answer(0, [q.options[0].id])).toMatchObject({ ok: true });
    expect(await ben.answer(0, [q.options[0].id])).toMatchObject({ ok: true });
    expect(await cid.answer(0, [q.options[1].id])).toMatchObject({ ok: true }); // wrong → 0
    games.clock = realClock;
    await g.action('close');
    await g.hostState.until((v) => v.phase === 'REVEAL');
    await g.action('show_leaderboard');
    await g.action('finish');
    const fin = await g.hostState.until((v) => v.phase === 'FINISHED');
    // Cid, Dee and Eve share rank 3 but scored nothing, so they are not on the podium.
    expect(fin.standings!.map((e) => [e.nickname, e.rank, e.score])).toEqual([
      ['Ana', 1, 500],
      ['Ben', 1, 500],
      ['Cid', 3, 0],
      ['Dee', 3, 0],
      ['Eve', 3, 0],
    ]);
    expect(fin.podium!.map((e) => [e.nickname, e.rank])).toEqual([
      ['Ana', 1],
      ['Ben', 1],
    ]);
  });

  it('a game where nobody scores (poll-only) finishes with an empty podium', async () => {
    const q = snapQuestion('poll', { options: ['Tea', 'Coffee'] });
    const g = await setupGame([q]);
    const display = await g.attachDisplay();
    const ann = await g.joinPlayer('Ann');
    const bo = await g.joinPlayer('Bo');
    await g.action('start');
    await ann.state.until((v) => v.phase === 'QUESTION_OPEN');
    await ann.answer(0, [q.options[0].id]);
    await bo.answer(0, [q.options[1].id]); // everyone answered → auto-lock
    await g.hostState.until((v) => v.phase === 'REVEAL');
    await g.action('show_leaderboard');
    await g.action('finish');
    const fin = await g.hostState.until((v) => v.phase === 'FINISHED');
    expect(fin.podium).toEqual([]);
    expect(fin.standings!.map((e) => [e.nickname, e.rank, e.score])).toEqual([
      ['Ann', 1, 0],
      ['Bo', 1, 0],
    ]);
    expect((await display.state.until((v) => v.phase === 'FINISHED')).podium).toEqual([]);
    expect((await ann.state.until((v) => v.phase === 'FINISHED')).me).toMatchObject({ score: 0, rank: 1 });
  });
});

describe('countdown (upcoming question image, never the options)', () => {
  it('during the countdown, and a pause in it, every role gets the prompt, image and image framing but no option ids, texts or images', async () => {
    const imageDisplay = {
      stage: { fit: 'cover', zoom: 1.5, x: 30, y: 70, size: 'large' },
      phone: { fit: 'contain', zoom: 1, x: 50, y: 50, size: 'medium', show: true },
    } as const;
    const base = snapQuestion('multi', { options: ['Zanzibar-opt', 'Quokka-opt', 'Xylophone-opt'], correct: [0, 1], imageKey: 'promptimage0123456789.png' });
    const withImage: SnapshotQuestion = {
      ...base,
      imageAlt: 'A lighthouse at dusk',
      imageDisplay,
      options: base.options.map((o, i) => ({ ...o, imageKey: `optionimage${i}abcdefghij.png`, imageAlt: `Option artwork ${i}` })),
    };
    const plain = snapQuestion('single', { prompt: 'No picture here' }); // no imageDisplay at all, like an older snapshot
    const g = await setupGame([withImage, plain], { countdownMs: 1500 });
    const display = await g.attachDisplay();
    const alice = await g.joinPlayer('Alice');

    expect(await g.action('start')).toEqual({ ok: true });
    const views: (PlayerView | HostView | DisplayView)[] = [
      await alice.state.until((v) => v.phase === 'COUNTDOWN'),
      await g.hostState.until((v) => v.phase === 'COUNTDOWN'),
      await display.state.until((v) => v.phase === 'COUNTDOWN'),
    ];
    expect(await g.action('pause')).toEqual({ ok: true });
    views.push(
      await alice.state.until((v) => v.phase === 'PAUSED'),
      await g.hostState.until((v) => v.phase === 'PAUSED'),
      await display.state.until((v) => v.phase === 'PAUSED'),
    );
    for (const v of views) {
      expect(v.question).toEqual({
        id: withImage.id,
        index: 0,
        total: 2,
        type: 'multi',
        prompt: withImage.prompt,
        imageUrl: '/media/promptimage0123456789.png',
        imageAlt: 'A lighthouse at dusk',
        durationSec: withImage.durationSec,
        points: withImage.points,
        scored: true,
        options: [],
        imageDisplay,
      });
    }

    // Nothing option-related in ANY countdown payload (host, display or phone).
    const countdownMsgs = [...alice.state.msgs, ...g.hostState.msgs, ...display.state.msgs].filter(
      (m) => m.view.phase === 'COUNTDOWN' || (m.view.phase === 'PAUSED' && m.view.pausedFrom === 'COUNTDOWN'),
    );
    expect(countdownMsgs.length).toBeGreaterThanOrEqual(6);
    for (const m of countdownMsgs) {
      const json = JSON.stringify(m);
      for (const o of withImage.options) {
        for (const secret of [o.id, o.text, o.imageKey!, o.imageAlt]) expect(json, `${m.view.role}/${m.view.phase}`).not.toContain(secret);
      }
      const keys = deepKeys(m);
      expect(keys.has('isCorrect') || keys.has('correctOptionIds')).toBe(false);
    }

    // Same timing/flow: the options arrive when the question opens (with the same framing).
    expect(await g.action('resume')).toEqual({ ok: true });
    const open = await alice.state.until((v) => v.phase === 'QUESTION_OPEN', 4000);
    expect(open.question!.options.map((o) => [o.text, o.imageUrl])).toEqual(withImage.options.map((o) => [o.text, `/media/${o.imageKey}`]));
    expect(open.question!.imageDisplay).toEqual(imageDisplay);

    // A question without image settings → imageDisplay null (the original look), still no options in the countdown.
    await g.action('close');
    await g.hostState.until((v) => v.phase === 'REVEAL');
    await g.action('show_leaderboard');
    await g.action('next');
    const cd2 = await alice.state.until((v) => v.phase === 'COUNTDOWN' && v.questionIndex === 1);
    expect(cd2.question).toMatchObject({ prompt: 'No picture here', imageUrl: null, imageDisplay: null, options: [] });
  });
});

describe('answer rules', () => {
  it('duplicate submissions are idempotent; different submissions, bad options and answers after close are rejected', async () => {
    const q1 = snapQuestion('single');
    const q2 = snapQuestion('multi', { correct: [0, 1] });
    const g = await setupGame([q1, q2]);
    const alice = await g.joinPlayer('Alice');
    const bob = await g.joinPlayer('Bob');
    const [a, b] = q1.options.map((o) => o.id);

    expect(await alice.answer(0, [a])).toMatchObject({ ok: false, code: 'wrong_phase' }); // still in the lobby

    await g.action('start');
    await alice.state.until((v) => v.phase === 'QUESTION_OPEN');

    expect(await alice.answer(0, ['unknown-option-id'])).toMatchObject({ ok: false, code: 'invalid' });
    expect(await alice.answer(0, [q2.options[0].id])).toMatchObject({ ok: false, code: 'invalid' }); // option of another question
    expect(await alice.answer(0, [a, b])).toMatchObject({ ok: false, code: 'invalid' }); // single needs exactly one
    expect(await alice.answer(1, [a])).toMatchObject({ ok: false, code: 'wrong_phase' }); // future question
    expect(await alice.answer(0, [])).toMatchObject({ ok: false, code: 'invalid' }); // schema: at least one
    expect(await emitAck(alice.sock, 'player:answer', { sessionId: randomUUID(), questionIndex: 0, optionIds: [a], submissionId: randomUUID() })).toMatchObject({
      ok: false,
      code: 'unauthorized',
    });

    const sub = randomUUID();
    const first = await alice.answer(0, [a], sub);
    expect(first).toMatchObject({ ok: true, duplicate: false, optionIds: [a] });
    const retry = await alice.answer(0, [a], sub);
    expect(retry).toEqual({ ...first, duplicate: true }); // identical retry → same ack
    expect(await alice.answer(0, [b], randomUUID())).toMatchObject({ ok: false, code: 'already_answered' });
    expect(one<{ n: number }>(g.db, 'SELECT COUNT(*) AS n FROM answers WHERE session_id = ?', g.sessionId)!.n).toBe(1);

    await g.action('close');
    await g.hostState.until((v) => v.phase === 'REVEAL');
    expect(await bob.answer(0, [a])).toMatchObject({ ok: false, code: 'too_late' });
    expect(await alice.answer(0, [a], sub)).toMatchObject({ ok: true, duplicate: true }); // retry after close is still idempotent

    // Multi: duplicate ids rejected; a valid subset accepted.
    await g.action('show_leaderboard');
    await g.action('next');
    await alice.state.until((v) => v.phase === 'QUESTION_OPEN' && v.questionIndex === 1);
    const [m1, m2] = q2.options.map((o) => o.id);
    expect(await alice.answer(1, [m1, m1])).toMatchObject({ ok: false, code: 'invalid' });
    expect(await alice.answer(0, [a])).toMatchObject({ ok: false, code: 'too_late' }); // previous question
    expect(await alice.answer(1, [m2, m1])).toMatchObject({ ok: true, duplicate: false });
  });

  it('rejects an answer that arrives after the server deadline (5 s question) and locks on the timer', async () => {
    const q = snapQuestion('single', { durationSec: 5 });
    const g = await setupGame([q]);
    const alice = await g.joinPlayer('Alice');
    await g.joinPlayer('Bob');
    await g.action('start');
    const open = await alice.state.until((v) => v.phase === 'QUESTION_OPEN');
    const serverNow = alice.state.last()!.serverNow;
    expect(open.deadline! - serverNow).toBeLessThanOrEqual(5000);

    await sleep(open.deadline! - serverNow + ANSWER_GRACE_MS + 150);
    expect(await alice.answer(0, [q.options[0].id])).toMatchObject({ ok: false, code: 'too_late' });

    // The deadline timer locked the question without any host action.
    const rev = await g.hostState.until((v) => v.phase === 'REVEAL');
    expect(rev.reveal!.answeredCount).toBe(0);
    const reasons = all<{ reason: string }>(g.db, 'SELECT reason FROM score_events WHERE session_id = ?', g.sessionId).map((r) => r.reason);
    expect(reasons).toEqual(['no_answer', 'no_answer']);
  }, 15_000);

  it('judges deadlines on the server clock: grace-window answers score the 50% floor, later ones are too_late', async () => {
    const q = snapQuestion('single', { durationSec: 10, points: 1000 });
    const g = await setupGame([q]);
    const alice = await g.joinPlayer('Alice');
    const bob = await g.joinPlayer('Bob');
    await g.action('start');
    const open = await alice.state.until((v) => v.phase === 'QUESTION_OPEN');
    const deadline = open.deadline!;
    const games = g.srv.app.ctx.games;
    const realClock = games.clock;

    games.clock = { now: () => deadline + ANSWER_GRACE_MS - 50 }; // inside the grace window
    const late = await alice.answer(0, [q.options[0].id]);
    expect(late).toMatchObject({ ok: true, responseMs: 10_000 }); // clamped to the deadline
    games.clock = { now: () => deadline + ANSWER_GRACE_MS + 1 };
    expect(await bob.answer(0, [q.options[0].id])).toMatchObject({ ok: false, code: 'too_late' });
    expect(g.hostState.last()!.view.phase).toBe('QUESTION_OPEN'); // the real lock timer has not fired yet

    games.clock = realClock;
    await g.action('close');
    expect((await alice.state.until((v) => v.phase === 'REVEAL')).result).toMatchObject({ correct: true, pointsAwarded: 500 });
  });

  it('auto-locks once every connected, non-kicked player has answered (a dropped player only gets the reconnect grace)', async () => {
    const q = snapQuestion('single');
    const g = await setupGame([q]);
    g.srv.app.ctx.games.reconnectGraceMs = 1500;
    const alice = await g.joinPlayer('Alice');
    const bob = await g.joinPlayer('Bob');
    const carol = await g.joinPlayer('Carol');
    await g.action('start');
    await alice.state.until((v) => v.phase === 'QUESTION_OPEN');

    carol.sock.close(); // disconnected players are not waited for once their grace is over
    await g.hostState.until((v) => v.roster.find((r) => r.nickname === 'Carol')?.connected === false);
    await alice.answer(0, [q.options[0].id]);
    expect((await g.hostState.until((v) => v.answeredCount === 1)).phase).toBe('QUESTION_OPEN');
    const answeredAt = Date.now();
    await bob.answer(0, [q.options[1].id]);
    // Carol dropped < 1.5 s ago and might be refreshing: the question stays open for now…
    expect((await g.hostState.until((v) => v.answeredCount === 2)).phase).toBe('QUESTION_OPEN');
    // …and locks as soon as her grace runs out, long before the 20 s deadline.
    const rev = await g.hostState.until((v) => v.phase === 'REVEAL');
    expect(rev.reveal!.answeredCount).toBe(2);
    expect(Date.now() - answeredAt).toBeLessThan(3000);
    expect(all<{ reason: string }>(g.db, 'SELECT reason FROM score_events WHERE player_id = ?', carol.playerId)).toEqual([{ reason: 'no_answer' }]);
  });

  it('a player who refreshes mid-question keeps the question open and can still answer', async () => {
    const q = snapQuestion('single');
    const g = await setupGame([q]); // default 5 s reconnect grace
    const alice = await g.joinPlayer('Alice');
    const bob = await g.joinPlayer('Bob');
    await g.action('start');
    await alice.state.until((v) => v.phase === 'QUESTION_OPEN');
    await alice.answer(0, [q.options[0].id]);

    // Bob (the only one who has not answered) reloads the page: old socket closes, a new one resumes.
    bob.sock.close();
    await g.hostState.until((v) => v.roster.find((r) => r.nickname === 'Bob')?.connected === false);
    await sleep(300);
    const sock = await connectSocket(g.srv.baseUrl, '/game');
    sockets.push(sock);
    expect(await emitAck(sock, 'player:resume', { sessionId: g.sessionId, playerId: bob.playerId, reconnectToken: bob.token })).toEqual({
      ok: true,
      sessionId: g.sessionId,
      playerId: bob.playerId,
    });
    expect(g.hostState.last()!.view.phase).toBe('QUESTION_OPEN');
    const ack = await emitAck<AnswerAck | SocketError>(sock, 'player:answer', { sessionId: g.sessionId, questionIndex: 0, optionIds: [q.options[0].id], submissionId: randomUUID() });
    expect(ack).toMatchObject({ ok: true, duplicate: false });
    const rev = await g.hostState.until((v) => v.phase === 'REVEAL'); // everyone answered → auto-lock
    expect(rev.reveal).toMatchObject({ answeredCount: 2, correctCount: 2 });
    const reasons = all<{ player_id: string; reason: string }>(g.db, 'SELECT player_id, reason FROM score_events WHERE session_id = ?', g.sessionId);
    expect(reasons.find((r) => r.player_id === bob.playerId)!.reason).toBe('correct');
  });

  it('resume after a pause locks at once if the last unanswered player was kicked or dropped during the pause', async () => {
    for (const variant of ['kick', 'disconnect'] as const) {
      const q = snapQuestion('single', { durationSec: 20 });
      const g = await setupGame([q]);
      g.srv.app.ctx.games.reconnectGraceMs = 100;
      const alice = await g.joinPlayer('Alice');
      const bob = await g.joinPlayer('Bob');
      await g.action('start');
      await alice.state.until((v) => v.phase === 'QUESTION_OPEN');
      await alice.answer(0, [q.options[0].id]);
      expect(await g.action('pause')).toEqual({ ok: true });
      await g.hostState.until((v) => v.phase === 'PAUSED');

      if (variant === 'kick') {
        expect(await emitAck(g.hostSock, 'host:kick', { sessionId: g.sessionId, playerId: bob.playerId })).toEqual({ ok: true });
        await g.hostState.until((v) => v.roster.length === 1);
      } else {
        bob.sock.close();
        await g.hostState.until((v) => v.roster.find((r) => r.nickname === 'Bob')?.connected === false);
        await sleep(250); // past the reconnect grace
      }
      expect(g.hostState.last()!.view.phase).toBe('PAUSED'); // nothing locks while paused

      const resumedAt = Date.now();
      expect(await g.action('resume')).toEqual({ ok: true });
      const rev = await g.hostState.until((v) => v.phase === 'REVEAL', 2000);
      expect(rev.reveal!.answeredCount).toBe(1);
      expect(Date.now() - resumedAt, variant).toBeLessThan(2000); // not the remaining ~20 s
      expect(g.hostState.msgs.map((m) => m.event)).toEqual(expect.arrayContaining(['game_resumed', 'question_closed', 'answer_revealed']));
      for (const s of sockets.splice(0)) s.close();
      for (const srv of servers.splice(0)) await srv.close();
    }
  });
});

describe('authorization', () => {
  it('players and other users cannot control the session; host actions in the wrong phase fail', async () => {
    const g = await setupGame([snapQuestion('single')]);
    const alice = await g.joinPlayer('Alice');

    // Player socket (no cookie)
    expect(await emitAck(alice.sock, 'host:action', { sessionId: g.sessionId, action: 'start' })).toMatchObject({ ok: false, code: 'unauthorized' });
    expect(await emitAck(alice.sock, 'host:attach', { sessionId: g.sessionId })).toMatchObject({ ok: false, code: 'unauthorized' });

    // A different signed-in user
    const mallory = createUserDirect(g.db, 'mallory@x.test', 'Mallory');
    const mSock = await connectSocket(g.srv.baseUrl, '/game', mallory.cookie);
    sockets.push(mSock);
    expect(await emitAck(mSock, 'host:attach', { sessionId: g.sessionId })).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await emitAck(mSock, 'host:action', { sessionId: g.sessionId, action: 'start' })).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await emitAck(mSock, 'host:kick', { sessionId: g.sessionId, playerId: alice.playerId })).toMatchObject({ ok: false, code: 'forbidden' });
    expect(await emitAck(mSock, 'host:lock_join', { sessionId: g.sessionId, locked: true })).toMatchObject({ ok: false, code: 'forbidden' });

    // Host: invalid payloads / unknown sessions / wrong phase
    expect(await emitAck(g.hostSock, 'host:action', { sessionId: g.sessionId, action: 'explode' })).toMatchObject({ ok: false, code: 'invalid' });
    expect(await emitAck(g.hostSock, 'host:action', { sessionId: randomUUID(), action: 'start' })).toMatchObject({ ok: false, code: 'not_found' });
    expect(await emitAck(g.hostSock, 'display:attach', { sessionId: randomUUID() })).toMatchObject({ ok: false, code: 'not_found' });
    for (const a of ['close', 'show_leaderboard', 'next', 'finish', 'pause', 'resume']) {
      expect(await g.action(a)).toMatchObject({ ok: false, code: 'wrong_phase' });
    }
    expect(g.hostState.last()!.view.phase).toBe('LOBBY');
  });
});

describe('roster management', () => {
  it('kick: notifies and disconnects the player, blocks resume, keeps the nickname reserved', async () => {
    const g = await setupGame([snapQuestion('single')]);
    const alice = await g.joinPlayer('Alice');
    const bob = await g.joinPlayer('Bob');
    await bob.state.until((v) => v.playerCount === 2);

    const kicked = waitFor<{ message: string }>(alice.sock, 'kicked');
    const disconnected = new Promise<void>((r) => alice.sock.once('disconnect', () => r()));
    expect(await emitAck(g.hostSock, 'host:kick', { sessionId: g.sessionId, playerId: alice.playerId })).toEqual({ ok: true });
    expect((await kicked).message).toMatch(/removed/i);
    await disconnected;

    const roster = await g.hostState.until((v) => v.roster.length === 1);
    expect(roster.roster[0].nickname).toBe('Bob');
    expect((await bob.state.until((v) => v.playerCount === 1)).playerCount).toBe(1);
    expect(one<{ kicked: number }>(g.db, 'SELECT kicked FROM players WHERE id = ?', alice.playerId)!.kicked).toBe(1);

    const again = await connectSocket(g.srv.baseUrl, '/game');
    sockets.push(again);
    expect(await emitAck(again, 'player:resume', { sessionId: g.sessionId, playerId: alice.playerId, reconnectToken: alice.token })).toMatchObject({
      ok: false,
      code: 'kicked',
    });
    expect(await emitAck(again, 'player:join', { pin: g.pin, nickname: 'alice' })).toMatchObject({ ok: false, code: 'nickname_taken' });
    expect(await emitAck(g.hostSock, 'host:kick', { sessionId: g.sessionId, playerId: randomUUID() })).toMatchObject({ ok: false, code: 'not_found' });
  });

  it('nickname uniqueness, validation, join lock, unknown PIN and late join', async () => {
    const q = snapQuestion('single');
    const g = await setupGame([q, snapQuestion('single')]);
    await g.joinPlayer('Alice');
    const sock = await connectSocket(g.srv.baseUrl, '/game');
    sockets.push(sock);
    const join = (nickname: string, pin = g.pin) => emitAck(sock, 'player:join', { pin, nickname });

    expect(await join('  ALICE ')).toMatchObject({ ok: false, code: 'nickname_taken' }); // case/space-insensitive
    expect(await join('A')).toMatchObject({ ok: false, code: 'invalid' }); // too short
    expect(await join('<script>')).toMatchObject({ ok: false, code: 'invalid' });
    expect(await join('Bob', g.pin === '999999' ? '888888' : '999999')).toMatchObject({ ok: false, code: 'not_found' });

    expect(await emitAck(g.hostSock, 'host:lock_join', { sessionId: g.sessionId, locked: true })).toEqual({ ok: true });
    expect((await g.hostState.until((v) => v.joinLocked)).joinLocked).toBe(true);
    expect(await join('Bob')).toMatchObject({ ok: false, code: 'join_locked' });
    expect((await g.api.get(`/api/join/${g.pin}`)).body).toMatchObject({ sessionId: g.sessionId, joinable: false, reason: 'locked' });

    expect(await emitAck(g.hostSock, 'host:lock_join', { sessionId: g.sessionId, locked: false })).toEqual({ ok: true });
    // Late join after the game started is allowed and starts at 0.
    await g.action('start');
    await g.hostState.until((v) => v.phase === 'QUESTION_OPEN');
    const late = await g.joinPlayer('Latecomer');
    const lateView = late.state.last()!.view;
    expect(lateView).toMatchObject({ phase: 'QUESTION_OPEN', questionIndex: 0, myAnswer: null });
    expect(lateView.me).toMatchObject({ nickname: 'Latecomer', score: 0, rank: null });
    expect(await late.answer(0, [q.options[0].id])).toMatchObject({ ok: true });
  });
});

describe('pause / resume / cancel', () => {
  it('pause freezes the remaining time and resume restores it (open question)', async () => {
    const q = snapQuestion('single', { durationSec: 20 });
    const g = await setupGame([q]);
    const alice = await g.joinPlayer('Alice');
    await g.joinPlayer('Bob');
    await g.action('start');
    await alice.state.until((v) => v.phase === 'QUESTION_OPEN');
    await sleep(300);

    expect(await g.action('pause')).toEqual({ ok: true });
    const paused = await alice.state.until((v) => v.phase === 'PAUSED');
    expect(paused).toMatchObject({ pausedFrom: 'QUESTION_OPEN', deadline: null });
    expect(paused.pausedRemainingMs!).toBeGreaterThan(18_500);
    expect(paused.pausedRemainingMs!).toBeLessThan(19_800);
    expect(paused.question!.options).toHaveLength(4);
    expect(await alice.answer(0, [q.options[0].id])).toMatchObject({ ok: false, code: 'wrong_phase' });
    expect(await g.action('pause')).toMatchObject({ ok: false, code: 'wrong_phase' });

    await sleep(700);
    expect(await g.action('resume')).toEqual({ ok: true });
    const resumed = await alice.state.until((v) => v.phase === 'QUESTION_OPEN' && v.pausedRemainingMs === null);
    const remainingAfter = resumed.deadline! - alice.state.last()!.serverNow;
    expect(Math.abs(remainingAfter - paused.pausedRemainingMs!)).toBeLessThan(150);

    // Response time excludes the paused interval (~300 ms elapsed before the pause).
    const ack = await alice.answer(0, [q.options[0].id]);
    expect(ack.ok).toBe(true);
    if (ack.ok) expect(ack.responseMs).toBeLessThan(900);
    expect(g.hostState.msgs.map((m) => m.event)).toEqual(expect.arrayContaining(['game_paused', 'game_resumed']));
  });

  it('pause during the countdown keeps the prompt hidden and resumes into the question', async () => {
    const q = snapQuestion('single');
    const g = await setupGame([q], { countdownMs: 1500 });
    const alice = await g.joinPlayer('Alice');
    await g.action('start');
    await alice.state.until((v) => v.phase === 'COUNTDOWN');
    expect(await g.action('pause')).toEqual({ ok: true });
    const paused = await alice.state.until((v) => v.phase === 'PAUSED');
    expect(paused.pausedFrom).toBe('COUNTDOWN');
    expect(paused.question!.options).toEqual([]);
    expect(paused.pausedRemainingMs!).toBeGreaterThan(1000);
    await sleep(1700); // longer than the countdown: it must not elapse while paused
    expect(alice.state.last()!.view.phase).toBe('PAUSED');
    await g.action('resume');
    const cd = await alice.state.until((v) => v.phase === 'COUNTDOWN');
    expect(cd.countdownEndsAt! - alice.state.last()!.serverNow).toBeGreaterThan(900);
    await alice.state.until((v) => v.phase === 'QUESTION_OPEN', 4000);
  });

  it('cancel ends the game from any phase without revealing answers', async () => {
    const q = snapQuestion('single');
    const g = await setupGame([q]);
    const alice = await g.joinPlayer('Alice');
    await g.joinPlayer('Bob');
    await g.action('start');
    await alice.state.until((v) => v.phase === 'QUESTION_OPEN');
    await alice.answer(0, [q.options[0].id]);

    expect(await g.action('cancel')).toEqual({ ok: true });
    const cancelled = await alice.state.until((v) => v.phase === 'CANCELLED');
    expect(cancelled.result).toBeNull();
    expect(cancelled.question).toBeNull();
    expect(deepKeys(alice.state.last()).has('correctOptionIds')).toBe(false);
    expect(alice.state.last()!.event).toBe('game_cancelled');
    expect(one<{ status: string; ended_at: number }>(g.db, 'SELECT status, ended_at FROM game_sessions WHERE id = ?', g.sessionId)).toMatchObject({
      status: 'cancelled',
    });
    expect(await g.action('start')).toMatchObject({ ok: false, code: 'session_ended' });
    expect(await alice.answer(0, [q.options[0].id])).toMatchObject({ ok: false, code: 'session_ended' });
    expect(g.srv.app.ctx.games.activeCount()).toBe(0);

    // A display attaching after the end still gets the final state.
    const display = await g.attachDisplay();
    expect(display.state.last()!.view.phase).toBe('CANCELLED');
  });

  it('the idle sweep expires inactive sessions', async () => {
    const g = await setupGame([snapQuestion('single')]);
    const alice = await g.joinPlayer('Alice');
    const games = g.srv.app.ctx.games;
    games.sweepIdle();
    expect(games.activeCount()).toBe(1); // recently active

    const idleMs = g.srv.app.ctx.config.sessionIdleMs;
    games.clock = { now: () => Date.now() + idleMs + 60_000 };
    games.sweepIdle();
    await alice.state.until((v) => v.phase === 'CANCELLED');
    expect(alice.state.last()!.event).toBe('game_cancelled');
    expect(one<{ status: string; phase: string }>(g.db, 'SELECT status, phase FROM game_sessions WHERE id = ?', g.sessionId)).toEqual({
      status: 'expired',
      phase: 'CANCELLED',
    });
    expect(games.activeCount()).toBe(0);
    expect((await g.api.get(`/api/join/${g.pin}`)).status).toBe(404);
  });
});

describe('joining: idempotent retries', () => {
  it('player:join with a joinId is idempotent: a retry after a lost ack gets the same player back with a fresh token', async () => {
    const g = await setupGame([snapQuestion('single')]);
    const joinId = randomUUID();
    const s1 = await connectSocket(g.srv.baseUrl, '/game');
    sockets.push(s1);
    const first = await emitAck<PlayerJoinOk | SocketError>(s1, 'player:join', { pin: g.pin, nickname: 'Dana', joinId });
    if (!first.ok) throw new Error(first.code);
    // The ack never reached the phone (Wi-Fi dropped): it reconnects and sends the same join again.
    s1.close();
    await g.hostState.until((v) => v.roster.length === 1 && !v.roster[0].connected);

    const s2 = await connectSocket(g.srv.baseUrl, '/game');
    sockets.push(s2);
    const s2State = track<PlayerView>(s2);
    const retry = await emitAck<PlayerJoinOk | SocketError>(s2, 'player:join', { pin: g.pin, nickname: 'Dana', joinId });
    if (!retry.ok) throw new Error(retry.code);
    expect(retry).toMatchObject({ sessionId: g.sessionId, playerId: first.playerId });
    expect(retry.reconnectToken).not.toBe(first.reconnectToken);
    expect((await s2State.until((v) => v.me.playerId === first.playerId)).playerCount).toBe(1);
    const host = await g.hostState.until((v) => v.roster.length === 1 && v.roster[0].connected);
    expect(host.playerCount).toBe(1);
    expect(one<{ n: number }>(g.db, 'SELECT COUNT(*) AS n FROM players WHERE session_id = ?', g.sessionId)!.n).toBe(1);

    // The first token is retired; the new one resumes.
    const s3 = await connectSocket(g.srv.baseUrl, '/game');
    sockets.push(s3);
    const resume = (reconnectToken: string) => emitAck(s3, 'player:resume', { sessionId: g.sessionId, playerId: first.playerId, reconnectToken });
    expect(await resume(first.reconnectToken)).toMatchObject({ ok: false, code: 'unauthorized' });
    expect(await resume(retry.reconnectToken)).toEqual({ ok: true, sessionId: g.sessionId, playerId: first.playerId });

    // Nobody else can claim the nickname: a different joinId, no joinId, or a malformed one.
    const s4 = await connectSocket(g.srv.baseUrl, '/game');
    sockets.push(s4);
    expect(await emitAck(s4, 'player:join', { pin: g.pin, nickname: 'dana', joinId: randomUUID() })).toMatchObject({ ok: false, code: 'nickname_taken' });
    expect(await emitAck(s4, 'player:join', { pin: g.pin, nickname: 'Dana' })).toMatchObject({ ok: false, code: 'nickname_taken' });
    expect(await emitAck(s4, 'player:join', { pin: g.pin, nickname: 'Dana', joinId: 'x' })).toMatchObject({ ok: false, code: 'invalid' });
    // The joinId only replays its own nickname, and never for a kicked player.
    expect(await emitAck(s4, 'player:join', { pin: g.pin, nickname: 'Other', joinId })).toMatchObject({ ok: true });
    expect(await emitAck(g.hostSock, 'host:kick', { sessionId: g.sessionId, playerId: first.playerId })).toEqual({ ok: true });
    const s5 = await connectSocket(g.srv.baseUrl, '/game');
    sockets.push(s5);
    expect(await emitAck(s5, 'player:join', { pin: g.pin, nickname: 'Dana', joinId })).toMatchObject({ ok: false, code: 'nickname_taken' });
  });
});

describe('join rate limits (enabled)', () => {
  it('derives the socket client IP like Express trust proxy: N hops from the right, never the spoofable leftmost entry', () => {
    expect(forwardedClientIp('1.1.1.1', '10.0.0.1', 0)).toBe('10.0.0.1');
    expect(forwardedClientIp(undefined, '10.0.0.1', 1)).toBe('10.0.0.1');
    expect(forwardedClientIp('6.6.6.6, 203.0.113.5', '10.0.0.1', 1)).toBe('203.0.113.5');
    expect(forwardedClientIp('6.6.6.6, 203.0.113.5,10.0.0.2', '10.0.0.1', 2)).toBe('203.0.113.5');
    expect(forwardedClientIp(['6.6.6.6', '203.0.113.5'], '10.0.0.1', 1)).toBe('203.0.113.5');
    expect(forwardedClientIp('203.0.113.5', '10.0.0.1', 3)).toBe('203.0.113.5'); // fewer hops than trusted
  });

  it('behind a trusted proxy, every player with their own IP can look up the PIN and join', async () => {
    const g = await setupGame([snapQuestion('single')], { disableRateLimit: false, trustProxy: 1 });
    const results: unknown[] = [];
    for (let i = 1; i <= 15; i++) {
      const ip = `203.0.113.${i}`;
      expect((await g.api.request('GET', `/api/join/${g.pin}`, undefined, { headers: { 'X-Forwarded-For': ip } })).status).toBe(200);
      const sock = await connectFrom(g.srv.baseUrl, ip);
      results.push(await emitAck(sock, 'player:join', { pin: g.pin, nickname: `Player ${i}` }));
    }
    expect(results.every((r) => (r as { ok: boolean }).ok)).toBe(true);
    expect((await g.hostState.until((v) => v.playerCount === 15)).roster).toHaveLength(15);
  });

  it('a whole office behind ONE NAT IP can fill a 50-player game', async () => {
    const g = await setupGame([snapQuestion('single')], { disableRateLimit: false });
    const acks = await Promise.all(
      Array.from({ length: 50 }, async (_, i) => {
        const lookup = await new ApiClient(g.srv.baseUrl).get(`/api/join/${g.pin}`);
        expect(lookup.status).toBe(200);
        const sock = await connectFrom(g.srv.baseUrl);
        return emitAck<PlayerJoinOk | SocketError>(sock, 'player:join', { pin: g.pin, nickname: `Phone ${i + 1}` });
      }),
    );
    expect(acks.filter((a) => !a.ok)).toEqual([]);
    expect((await g.hostState.until((v) => v.playerCount === 50)).playerCount).toBe(50);
  }, 30_000);

  it('PIN guessing is limited strictly per client IP across the HTTP lookup and the socket join; a blocked IP cannot probe live PINs', async () => {
    const g = await setupGame([snapQuestion('single')], { disableRateLimit: false, trustProxy: 1 });
    const budget = JOIN_LIMITS.pinMiss.max;
    const guesser = '198.51.100.7';
    const wrongPins = Array.from({ length: budget + 5 }, (_, i) => String(100000 + i)).filter((p) => p !== g.pin);
    const lookup = (pin: string, xff: string) => g.api.request('GET', `/api/join/${pin}`, undefined, { headers: { 'X-Forwarded-For': xff } });

    // Half the budget over sockets (several sockets: each socket has its own small cap), half over HTTP.
    const socketMisses = Math.floor(budget / 2);
    for (let i = 0; i < socketMisses; i++) {
      const sock = await connectFrom(g.srv.baseUrl, guesser);
      expect(await emitAck(sock, 'player:join', { pin: wrongPins[i], nickname: 'Guesser' })).toMatchObject({ ok: false, code: 'not_found' });
    }
    for (let i = socketMisses; i < budget; i++) expect((await lookup(wrongPins[i], guesser)).status).toBe(404);

    // Budget used: even the LIVE pin is refused for this IP (over HTTP and socket) — and rotating
    // the leftmost X-Forwarded-For entry does not help.
    expect((await lookup(g.pin, guesser)).status).toBe(429);
    expect((await lookup(g.pin, `10.9.9.9, ${guesser}`)).status).toBe(429);
    expect((await lookup(wrongPins[budget], guesser)).status).toBe(429);
    const blocked = await connectFrom(g.srv.baseUrl, `10.8.8.8, ${guesser}`);
    expect(await emitAck(blocked, 'player:join', { pin: g.pin, nickname: 'Sneaky' })).toMatchObject({ ok: false, code: 'rate_limited' });

    // Other people (other IPs) are unaffected.
    expect((await lookup(g.pin, '203.0.113.50')).status).toBe(200);
    const fine = await connectFrom(g.srv.baseUrl, '203.0.113.50');
    expect(await emitAck(fine, 'player:join', { pin: g.pin, nickname: 'Fine' })).toMatchObject({ ok: true });
  });

  it("a NAT'd venue reloading the previous game's join page is not PIN guessing: the next game still joins", async () => {
    const g = await setupGame([snapQuestion('single')], { disableRateLimit: false, trustProxy: 1 });
    const games = g.srv.app.ctx.games;
    const budget = JOIN_LIMITS.pinMiss.max;
    const lookup = (pin: string, xff: string) => g.api.request('GET', `/api/join/${pin}`, undefined, { headers: { 'X-Forwarded-For': xff } });
    const socketJoin = async (pin: string, xff: string, nickname: string) =>
      emitAck<PlayerJoinOk | SocketError>(await connectFrom(g.srv.baseUrl, xff), 'player:join', { pin, nickname });

    // Game 1 is played from the venue, then cancelled; the host launches game 2 (another PIN).
    const venue = '198.51.100.20';
    expect(await socketJoin(g.pin, venue, 'Early')).toMatchObject({ ok: true });
    await g.action('cancel');
    await g.hostState.until((v) => v.phase === 'CANCELLED');
    const pin2 = g.pin === '654321' ? '123456' : '654321';
    games.pinFactory = () => pin2;
    const game2 = await g.api.post<SessionCreated>(`/api/quizzes/${g.quiz.quizId}/sessions`, {});
    expect(game2.status).toBe(201);
    expect(game2.body.pin).toBe(pin2);

    // Every phone still on /join/<old PIN> reloads it, well past the miss budget: 404, not counted.
    for (let i = 0; i < budget + 10; i++) expect((await lookup(g.pin, venue)).status).toBe(404);
    for (let i = 0; i < 3; i++) expect(await socketJoin(g.pin, venue, `Old ${i}`)).toMatchObject({ ok: false, code: 'not_found' });
    expect((await lookup(pin2, venue)).status).toBe(200);
    expect(await socketJoin(pin2, venue, 'Next')).toMatchObject({ ok: true });

    // Unknown PINs from the venue still use up the whole budget (none was spent on the old PIN).
    const unknown = Array.from({ length: budget + 3 }, (_, i) => String(100000 + i)).filter((p) => p !== g.pin && p !== pin2);
    for (let i = 0; i < budget - 1; i++) expect((await lookup(unknown[i], venue)).status).toBe(404);
    expect((await lookup(pin2, venue)).status).toBe(200);
    expect((await lookup(unknown[budget - 1], venue)).status).toBe(404);
    expect((await lookup(pin2, venue)).status).toBe(429);
    expect(await socketJoin(pin2, venue, 'Blocked')).toMatchObject({ ok: false, code: 'rate_limited' });

    // The exemption is for RECENTLY ended games only: a day later the old PIN counts as a miss again.
    const later = Date.now() + 24 * 3600_000 + 60_000;
    games.clock = { now: () => later };
    const nextDay = '198.51.100.21';
    for (let i = 0; i < budget; i++) expect((await lookup(g.pin, nextDay)).status).toBe(404);
    expect((await lookup(pin2, nextDay)).status).toBe(429);
  }, 30_000);

  it('one socket cannot hammer player:join; the trip is logged once', async () => {
    const warn = vi.spyOn(logger, 'warn');
    try {
      const g = await setupGame([snapQuestion('single')], { disableRateLimit: false });
      await g.joinPlayer('Taken');
      const sock = await connectFrom(g.srv.baseUrl);
      const codes: string[] = [];
      for (let i = 0; i < JOIN_LIMITS.perSocket.max + 3; i++) {
        const ack = await emitAck<PlayerJoinOk | SocketError>(sock, 'player:join', { pin: g.pin, nickname: 'Taken' });
        codes.push(ack.ok ? 'ok' : ack.code);
      }
      expect(codes.slice(0, JOIN_LIMITS.perSocket.max).every((c) => c === 'nickname_taken')).toBe(true);
      expect(codes.slice(JOIN_LIMITS.perSocket.max)).toEqual(['rate_limited', 'rate_limited', 'rate_limited']);
      expect(warn.mock.calls.filter(([msg, meta]) => msg === 'join_rate_limited' && meta?.scope === 'socket')).toHaveLength(1);
      // A fresh socket from the same IP still joins.
      const other = await connectFrom(g.srv.baseUrl);
      expect(await emitAck(other, 'player:join', { pin: g.pin, nickname: 'Second' })).toMatchObject({ ok: true });
    } finally {
      warn.mockRestore();
    }
  });
});

describe('operational logs', () => {
  it('logs session lifecycle and join rejections by code, never nicknames or tokens', async () => {
    const info = vi.spyOn(logger, 'info');
    try {
      const q = snapQuestion('single');
      const g = await setupGame([q]);
      const alice = await g.joinPlayer('Secretname');
      const sock = await connectSocket(g.srv.baseUrl, '/game');
      sockets.push(sock);
      expect(await emitAck(sock, 'player:join', { pin: g.pin, nickname: 'secretname' })).toMatchObject({ code: 'nickname_taken' });
      expect(await emitAck(sock, 'player:join', { pin: g.pin === '999999' ? '888888' : '999999', nickname: 'Zed' })).toMatchObject({ code: 'not_found' });
      await g.action('start');
      await alice.state.until((v) => v.phase === 'QUESTION_OPEN');
      await alice.answer(0, [q.options[0].id]); // only player → auto-lock
      await g.hostState.until((v) => v.phase === 'REVEAL');
      await g.action('show_leaderboard');
      await g.action('finish');
      await g.hostState.until((v) => v.phase === 'FINISHED');

      const lines = info.mock.calls.map(([msg, meta]) => ({ msg, ...meta }));
      expect(lines).toContainEqual(expect.objectContaining({ msg: 'session_created', sessionId: g.sessionId, quizId: g.quiz.quizId, hostId: g.host.userId }));
      expect(lines).toContainEqual(expect.objectContaining({ msg: 'session_started', sessionId: g.sessionId, players: 1, questions: 1 }));
      expect(lines).toContainEqual(expect.objectContaining({ msg: 'join_rejected', code: 'nickname_taken', sessionId: g.sessionId }));
      expect(lines).toContainEqual(expect.objectContaining({ msg: 'join_rejected', code: 'not_found' }));
      expect(lines).toContainEqual(
        expect.objectContaining({ msg: 'session_ended', sessionId: g.sessionId, status: 'finished', players: 1, questionsPlayed: 1, answers: 1 }),
      );
      const text = JSON.stringify(info.mock.calls);
      expect(text).not.toMatch(/secretname/i);
      expect(text).not.toContain(alice.token);
    } finally {
      info.mockRestore();
    }
  });
});
