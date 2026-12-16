/**
 * Multi-select partial credit through the live game (enhancement 1): accuracy beats speed,
 * select-all scores nothing, single-answer scoring is unchanged, and reveal / results / CSV / the
 * database all carry the partial outcome. Answers stored before partial credit existed keep their
 * all-or-nothing meaning.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { Socket } from 'socket.io-client';
import { ApiClient, connectSocket, createUserDirect, emitAck, insertPublishedQuiz, snapQuestion, startTestServer, type TestServer } from './helpers.ts';
import { all, one, run } from '../server/db/db.ts';
import { answerOutcome } from '../server/game/model.ts';
import { loadAnswers } from '../server/game/repo.ts';
import { ANSWER_GRACE_MS } from '../shared/constants.ts';
import type {
  AnswerAck,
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

const servers: TestServer[] = [];
const sockets: Socket[] = [];

afterEach(async () => {
  for (const s of sockets.splice(0)) s.close();
  for (const srv of servers.splice(0)) await srv.close();
});

function track<V extends GameView>(socket: Socket) {
  const msgs: SessionStateMessage<V>[] = [];
  const waiters = new Set<(m: SessionStateMessage<V>) => void>();
  socket.on('session_state', (m: SessionStateMessage<V>) => {
    msgs.push(m);
    for (const w of [...waiters]) w(m);
  });
  return {
    msgs,
    until(pred: (v: V) => boolean, timeoutMs = 5000): Promise<V> {
      const cur = msgs.at(-1);
      if (cur && pred(cur.view)) return Promise.resolve(cur.view);
      return new Promise((resolve, reject) => {
        const w = (m: SessionStateMessage<V>) => {
          if (!pred(m.view)) return;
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
    },
  };
}

async function setupGame(questions: SnapshotQuestion[]) {
  const srv = await startTestServer();
  servers.push(srv);
  const db = srv.app.ctx.db;
  const host = createUserDirect(db, 'host@x.test', 'Host');
  const quiz = insertPublishedQuiz(db, host.userId, questions, 'Partial Credit Quiz');
  const api = new ApiClient(srv.baseUrl);
  api.cookie = host.cookie;
  const created = await api.post<SessionCreated>(`/api/quizzes/${quiz.quizId}/sessions`, {});
  expect(created.status).toBe(201);
  const { sessionId, pin } = created.body;
  const hostSock = await connectSocket(srv.baseUrl, '/game', host.cookie);
  sockets.push(hostSock);
  const hostState = track<HostView>(hostSock);
  expect(await emitAck(hostSock, 'host:attach', { sessionId })).toEqual({ ok: true });
  const action = (a: string) => emitAck<{ ok: true } | SocketError>(hostSock, 'host:action', { sessionId, action: a });
  const games = srv.app.ctx.games;

  async function joinPlayer(nickname: string) {
    const sock = await connectSocket(srv.baseUrl, '/game');
    sockets.push(sock);
    const state = track<PlayerView>(sock);
    const ack = await emitAck<PlayerJoinOk | SocketError>(sock, 'player:join', { pin, nickname });
    if (!ack.ok) throw new Error(`join failed: ${ack.code}`);
    await state.until((v) => v.me.playerId === ack.playerId);
    return { sock, state, nickname, playerId: ack.playerId };
  }
  type Player = Awaited<ReturnType<typeof joinPlayer>>;

  /** Submit an answer as if it reached the server `offsetMs` after the question opened (server clock). */
  async function answerAt(p: Player, open: { questionIndex: number; deadline: number | null; question: { durationSec: number } | null }, optionIds: string[], offsetMs: number) {
    const openedAt = open.deadline! - open.question!.durationSec * 1000;
    const real = games.clock;
    games.clock = { now: () => openedAt + offsetMs };
    try {
      const ack = await emitAck<AnswerAck | SocketError>(p.sock, 'player:answer', { sessionId, questionIndex: open.questionIndex, optionIds, submissionId: randomUUID() });
      expect(ack).toMatchObject({ ok: true });
      return ack as AnswerAck;
    } finally {
      games.clock = real;
    }
  }

  return { srv, db, host, api, sessionId, pin, hostState, action, joinPlayer, answerAt };
}

describe('multi-select partial credit in a live game', () => {
  it('accuracy beats speed: 2-of-2 > 1-of-2 > 0, even when the partial answer is the fastest; select-all and cancelling picks score 0', async () => {
    const multiQ = snapQuestion('multi', { options: ['Mercury', 'Venus', 'Pluto', 'Ceres'], correct: [0, 1], durationSec: 20, points: 1000 });
    const singleQ = snapQuestion('single', { options: ['Red', 'Blue', 'Green'], correct: [1], durationSec: 20, points: 1000 });
    const g = await setupGame([multiQ, singleQ]);
    const full = await g.joinPlayer('Full Slow');
    const half = await g.joinPlayer('Half Fast');
    const mixed = await g.joinPlayer('Mixed');
    const every = await g.joinPlayer('Select All');
    const [A, B, C, D] = multiQ.options.map((o) => o.id);

    await g.action('start');
    const open = await full.state.until((v) => v.phase === 'QUESTION_OPEN');
    await g.answerAt(every, open, [A, B, C, D], 10); // fastest of all, but every option → 0
    await g.answerAt(half, open, [A], 100); // the fastest real answer: 1 of 2 correct
    await g.answerAt(mixed, open, [A, C], 200); // 1 of 2 correct, 1 of 2 wrong → cancels out
    await g.answerAt(full, open, [B, A], 20_000 + ANSWER_GRACE_MS - 50); // the slowest possible full answer (clamped to the deadline)
    const rev = await g.hostState.until((v) => v.phase === 'REVEAL'); // everyone answered → auto-lock

    const halfPoints = Math.round(1000 * 0.5 * 0.5 * (0.75 + 0.25 * ((20_000 - 100) / 20_000))); // 250
    const results = Object.fromEntries(
      await Promise.all([full, half, mixed, every].map(async (p) => [p.nickname, (await p.state.until((v) => v.phase === 'REVEAL')).result!] as const)),
    );
    expect(results['Full Slow']).toMatchObject({ correct: true, outcome: 'correct', accuracy: 1, correctSelected: 2, correctTotal: 2, wrongSelected: 0, pointsAwarded: 500 });
    expect(results['Half Fast']).toMatchObject({ correct: false, outcome: 'partial', accuracy: 0.5, correctSelected: 1, correctTotal: 2, wrongSelected: 0, pointsAwarded: halfPoints });
    expect(results.Mixed).toMatchObject({ correct: false, outcome: 'incorrect', accuracy: 0, correctSelected: 1, wrongSelected: 1, pointsAwarded: 0 });
    expect(results['Select All']).toMatchObject({ correct: false, outcome: 'incorrect', accuracy: 0, correctSelected: 2, wrongSelected: 2, pointsAwarded: 0 });
    expect(results['Full Slow'].pointsAwarded).toBeGreaterThan(results['Half Fast'].pointsAwarded);
    expect(results['Half Fast'].pointsAwarded).toBeGreaterThan(results.Mixed.pointsAwarded);
    expect(rev.reveal).toMatchObject({ answeredCount: 4, correctCount: 1, partialCount: 1, counts: { [A]: 4, [B]: 2, [C]: 2, [D]: 1 } });

    await g.action('show_leaderboard');
    const lb = await g.hostState.until((v) => v.phase === 'LEADERBOARD');
    expect(lb.standings!.map((e) => [e.nickname, e.rank, e.score, e.lastPoints])).toEqual([
      ['Full Slow', 1, 500, 500],
      ['Half Fast', 2, halfPoints, halfPoints],
      ['Mixed', 3, 0, 0],
      ['Select All', 3, 0, 0],
    ]);

    // Q2 (single answer): scoring is exactly as before — no partial outcome exists.
    await g.action('next');
    const open2 = await full.state.until((v) => v.phase === 'QUESTION_OPEN' && v.questionIndex === 1);
    await g.answerAt(full, open2, [singleQ.options[1].id], 5_000); // 1000 × (0.5 + 0.5 × 0.75) = 875
    await g.answerAt(half, open2, [singleQ.options[0].id], 1_000);
    await g.answerAt(mixed, open2, [singleQ.options[1].id], 10_000); // 750
    await g.action('close');
    const rev2 = await g.hostState.until((v) => v.phase === 'REVEAL' && v.questionIndex === 1);
    expect(rev2.reveal).toMatchObject({ answeredCount: 3, correctCount: 2, partialCount: 0 });
    expect((await full.state.until((v) => v.phase === 'REVEAL' && v.questionIndex === 1)).result).toMatchObject({ outcome: 'correct', pointsAwarded: 875, correctTotal: 1 });
    expect((await half.state.until((v) => v.phase === 'REVEAL' && v.questionIndex === 1)).result).toMatchObject({ outcome: 'incorrect', pointsAwarded: 0, correctSelected: 0, wrongSelected: 1 });
    expect((await mixed.state.until((v) => v.phase === 'REVEAL' && v.questionIndex === 1)).result).toMatchObject({ outcome: 'correct', pointsAwarded: 750 });
    expect((await every.state.until((v) => v.phase === 'REVEAL' && v.questionIndex === 1)).result).toMatchObject({
      outcome: 'no_answer',
      answered: false,
      accuracy: 0,
      correctSelected: 0,
      correctTotal: 1,
      pointsAwarded: 0,
    });
    await g.action('show_leaderboard');
    await g.action('finish');
    await g.hostState.until((v) => v.phase === 'FINISHED');

    // Database: is_correct only for FULLY correct answers, accuracy per answer, reason 'partial'.
    const answers = all<{ player_id: string; question_index: number; is_correct: number | null; accuracy: number | null; awarded_points: number }>(
      g.db,
      'SELECT player_id, question_index, is_correct, accuracy, awarded_points FROM answers WHERE session_id = ? AND question_index = 0',
      g.sessionId,
    );
    const byPlayer = (id: string) => answers.find((a) => a.player_id === id);
    expect(byPlayer(full.playerId)).toMatchObject({ is_correct: 1, accuracy: 1, awarded_points: 500 });
    expect(byPlayer(half.playerId)).toMatchObject({ is_correct: 0, accuracy: 0.5, awarded_points: halfPoints });
    expect(byPlayer(mixed.playerId)).toMatchObject({ is_correct: 0, accuracy: 0, awarded_points: 0 });
    expect(byPlayer(every.playerId)).toMatchObject({ is_correct: 0, accuracy: 0, awarded_points: 0 });
    const reasons = all<{ player_id: string; reason: string; delta: number }>(g.db, 'SELECT player_id, reason, delta FROM score_events WHERE session_id = ? AND question_index = 0', g.sessionId);
    expect(Object.fromEntries(reasons.map((r) => [r.player_id, [r.reason, r.delta]]))).toEqual({
      [full.playerId]: ['correct', 500],
      [half.playerId]: ['partial', halfPoints],
      [mixed.playerId]: ['incorrect', 0],
      [every.playerId]: ['incorrect', 0],
    });
    const sums = one<{ totals: number; awarded: number; events: number }>(
      g.db,
      `SELECT (SELECT SUM(total_score) FROM players WHERE session_id = ?) AS totals,
              (SELECT SUM(awarded_points) FROM answers WHERE session_id = ?) AS awarded,
              (SELECT SUM(delta) FROM score_events WHERE session_id = ?) AS events`,
      g.sessionId,
      g.sessionId,
      g.sessionId,
    )!;
    expect(sums.totals).toBe(sums.awarded);
    expect(sums.events).toBe(sums.awarded);

    // Results API and CSV carry the partial count.
    const res = await g.api.get<SessionResults>(`/api/sessions/${g.sessionId}/results`);
    expect(res.body.questions.map((q) => [q.answeredCount, q.correctCount, q.partialCount])).toEqual([
      [4, 1, 1],
      [3, 2, 0],
    ]);
    const csv = await g.api.get(`/api/sessions/${g.sessionId}/results.csv`);
    const lines = csv.text.replace(/^\uFEFF/, '').trimEnd().split('\r\n');
    // The pre-partial-credit columns keep their positions (Q1 is still column E); Partial is last.
    expect(lines[0]).toBe('Rank,Nickname,Score,Correct,Q1,Q2,Partial');
    expect(lines.slice(1)).toEqual([
      `1,Full Slow,${500 + 875},2,500,875,0`,
      `2,Mixed,750,1,0,750,0`,
      `3,Half Fast,${halfPoints},0,${halfPoints},0,1`,
      `4,Select All,0,0,0,0,0`,
    ]);
  });

  it('answers stored before partial credit existed (accuracy NULL) keep their all-or-nothing meaning', async () => {
    const multiQ = snapQuestion('multi', { options: ['A', 'B', 'C', 'D'], correct: [0, 1] });
    const g = await setupGame([multiQ]);
    const ann = await g.joinPlayer('Ann');
    const bob = await g.joinPlayer('Bob');
    await g.action('start');
    const open = await ann.state.until((v) => v.phase === 'QUESTION_OPEN');
    await g.answerAt(ann, open, [multiQ.options[0].id, multiQ.options[1].id], 1000);
    await g.answerAt(bob, open, [multiQ.options[0].id], 1000);
    await g.hostState.until((v) => v.phase === 'REVEAL');
    await g.action('show_leaderboard');
    await g.action('finish');
    await g.hostState.until((v) => v.phase === 'FINISHED');

    // Rewrite the rows the way the old all-or-nothing engine stored them (no accuracy, subset = wrong).
    run(g.db, 'UPDATE answers SET accuracy = NULL WHERE session_id = ?', g.sessionId);
    run(g.db, "UPDATE answers SET awarded_points = 0 WHERE session_id = ? AND player_id = ?", g.sessionId, bob.playerId);
    run(g.db, "UPDATE score_events SET reason = 'incorrect', delta = 0 WHERE session_id = ? AND player_id = ?", g.sessionId, bob.playerId);
    run(g.db, 'UPDATE players SET total_score = 0 WHERE id = ?', bob.playerId);

    const loaded = loadAnswers(g.db, g.sessionId, 0);
    const annRow = loaded.find((a) => a.playerId === ann.playerId)!;
    const bobRow = loaded.find((a) => a.playerId === bob.playerId)!;
    expect([annRow.correct, annRow.accuracy, answerOutcome('multi', annRow)]).toEqual([true, 1, 'correct']);
    expect([bobRow.correct, bobRow.accuracy, answerOutcome('multi', bobRow)]).toEqual([false, 0, 'incorrect']);
    const res = await g.api.get<SessionResults>(`/api/sessions/${g.sessionId}/results`);
    expect(res.body.questions[0]).toMatchObject({ answeredCount: 2, correctCount: 1, partialCount: 0 });
    expect(res.body.standings.map((e) => [e.nickname, e.score, e.streak])).toEqual([
      ['Ann', expect.any(Number), 1],
      ['Bob', 0, 0],
    ]);
  });
});
