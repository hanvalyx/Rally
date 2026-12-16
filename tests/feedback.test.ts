/**
 * Player feedback data (enhancement 5): answer streaks (fully correct only; partial credit and
 * misses end them, polls are skipped), rank movement, the gap to the next rank (ties included),
 * the leader's margin — all derived from the leaderboard everyone sees, only after the reveal,
 * and rebuilt identically after a server restart.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { Socket } from 'socket.io-client';
import { ApiClient, connectSocket, createUserDirect, emitAck, insertPublishedQuiz, snapQuestion, startTestServer } from './helpers.ts';
import { createApp, type RunningApp } from '../server/app.ts';
import { streakHistory, type ScoreEventRow } from '../server/game/repo.ts';
import { standingFacts } from '../server/game/views.ts';
import { buildLeaderboard } from '../shared/scoring.ts';
import type {
  AnswerAck,
  GameView,
  HostView,
  LeaderboardEntry,
  PlayerFeedback,
  PlayerJoinOk,
  PlayerView,
  QuestionType,
  SessionCreated,
  SessionResults,
  SessionStateMessage,
  SnapshotQuestion,
  SocketError,
} from '../shared/types.ts';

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
  return {
    msgs,
    last: () => msgs.at(-1)!.view,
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

/** One server boot: host socket, player join/resume and clock-controlled answers. */
function bootHandles(app: RunningApp, baseUrl: string, hostCookie: string, sessionId: string, pin: string) {
  const games = app.ctx.games;
  async function attachHost() {
    const sock = await connectSocket(baseUrl, '/game', hostCookie);
    sockets.push(sock);
    const state = track<HostView>(sock);
    expect(await emitAck(sock, 'host:attach', { sessionId })).toEqual({ ok: true });
    await state.until((v) => v.sessionId === sessionId);
    const action = async (a: string) => expect(await emitAck(sock, 'host:action', { sessionId, action: a })).toEqual({ ok: true });
    return { sock, state, action };
  }
  async function join(nickname: string) {
    const sock = await connectSocket(baseUrl, '/game');
    sockets.push(sock);
    const state = track<PlayerView>(sock);
    const ack = await emitAck<PlayerJoinOk | SocketError>(sock, 'player:join', { pin, nickname });
    if (!ack.ok) throw new Error(`join failed: ${ack.code}`);
    await state.until((v) => v.me.playerId === ack.playerId);
    return { sock, state, nickname, playerId: ack.playerId, token: ack.reconnectToken };
  }
  async function resume(p: { nickname: string; playerId: string; token: string }) {
    const sock = await connectSocket(baseUrl, '/game');
    sockets.push(sock);
    const state = track<PlayerView>(sock);
    expect(await emitAck(sock, 'player:resume', { sessionId, playerId: p.playerId, reconnectToken: p.token })).toMatchObject({ ok: true });
    await state.until((v) => v.me.playerId === p.playerId);
    return { sock, state, nickname: p.nickname, playerId: p.playerId, token: p.token };
  }
  type Player = Awaited<ReturnType<typeof join>>;
  /** Answer as if received `offsetMs` after the question opened (server clock). */
  async function answerAt(p: Player, open: PlayerView, optionIds: string[], offsetMs = 0) {
    const openedAt = open.deadline! - open.question!.durationSec * 1000;
    const real = games.clock;
    games.clock = { now: () => openedAt + offsetMs };
    try {
      const ack = await emitAck<AnswerAck | SocketError>(p.sock, 'player:answer', { sessionId, questionIndex: open.questionIndex, optionIds, submissionId: randomUUID() });
      expect(ack, `${p.nickname} answers Q${open.questionIndex + 1}`).toMatchObject({ ok: true });
    } finally {
      games.clock = real;
    }
  }
  return { attachHost, join, resume, answerAt };
}

async function setup(questions: SnapshotQuestion[]) {
  const srv = await startTestServer();
  let restarted = false;
  let current: RunningApp = srv.app;
  const closedApps = new Set<RunningApp>();
  const closeApp = async (app: RunningApp) => {
    if (closedApps.has(app)) return;
    closedApps.add(app);
    await app.close();
  };
  cleanups.push(async () => {
    if (!restarted) await srv.close(); // also removes the temp dir
  });
  const db = srv.app.ctx.db;
  const host = createUserDirect(db, 'host@x.test', 'Host');
  const quiz = insertPublishedQuiz(db, host.userId, questions, 'Feedback Quiz');
  const api = new ApiClient(srv.baseUrl);
  api.cookie = host.cookie;
  const created = await api.post<SessionCreated>(`/api/quizzes/${quiz.quizId}/sessions`, {});
  expect(created.status).toBe(201);
  const { sessionId, pin } = created.body;
  return {
    srv,
    host,
    sessionId,
    pin,
    boot: bootHandles(srv.app, srv.baseUrl, host.cookie, sessionId, pin),
    /** Stop the running server (keeping the DB) and boot a fresh process on the same database. */
    async restart() {
      if (!restarted) {
        restarted = true;
        cleanups.unshift(() => fs.rmSync(srv.tmpDir, { recursive: true, force: true })); // runs last
      }
      await closeApp(current);
      const app = createApp({
        databasePath: path.join(srv.tmpDir, 'test.db'),
        uploadDir: path.join(srv.tmpDir, 'uploads'),
        clientDistDir: path.join(srv.tmpDir, 'no-client'),
        countdownMs: 50,
        disableRateLimit: true,
        logRequests: false,
        publicUrl: '',
        port: 0,
      });
      const port = await app.listen(0);
      current = app;
      cleanups.push(() => closeApp(app));
      const baseUrl = `http://127.0.0.1:${port}`;
      return { app, baseUrl, boot: bootHandles(app, baseUrl, host.cookie, sessionId, pin) };
    },
  };
}

const ids = (q: SnapshotQuestion) => q.options.map((o) => o.id);
const pick = (f: PlayerFeedback | null) =>
  f && { streak: f.streak, best: f.bestStreak, lost: f.streakLost, rank: f.rank, prev: f.previousRank, delta: f.rankDelta, nextUp: f.nextUp, leadBy: f.leadBy };

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

describe('standingFacts (next rank / lead) from the shared leaderboard', () => {
  const board = (scores: [string, number][]) =>
    buildLeaderboard(
      scores.map(([nickname, score]) => ({ playerId: nickname.toLowerCase(), nickname, score })),
      new Map(),
      new Map(),
    );

  it('chases the closest strictly higher score (its rank, the first nickname there in display order) and skips ties', () => {
    const b = board([
      ['Ann', 300],
      ['Ben', 300],
      ['Cat', 200],
      ['Dan', 200],
      ['Eve', 100],
    ]);
    expect(b.map((e) => e.rank)).toEqual([1, 1, 3, 3, 5]);
    expect(standingFacts(b, 'eve')).toEqual({ nextUp: { rank: 3, nickname: 'Cat', pointsBehind: 100 }, leadBy: null });
    expect(standingFacts(b, 'dan')).toEqual({ nextUp: { rank: 1, nickname: 'Ann', pointsBehind: 100 }, leadBy: null });
    expect(standingFacts(b, 'cat')).toEqual(standingFacts(b, 'dan')); // tied players see the same target
    expect(standingFacts(b, 'ann')).toEqual({ nextUp: null, leadBy: null }); // tied for first: no lead
    expect(standingFacts(b, 'ben')).toEqual({ nextUp: null, leadBy: null });
  });

  it('a sole leader gets the margin to the next score; nobody alone or all tied gets a lead', () => {
    const b = board([
      ['Zed', 900],
      ['Amy', 650],
      ['Bo', 650],
    ]);
    expect(standingFacts(b, 'zed')).toEqual({ nextUp: null, leadBy: 250 });
    expect(standingFacts(b, 'bo')).toEqual({ nextUp: { rank: 1, nickname: 'Zed', pointsBehind: 250 }, leadBy: null });
    expect(standingFacts(board([['Solo', 500]]), 'solo')).toEqual({ nextUp: null, leadBy: null });
    expect(standingFacts(board([['A1', 0], ['B1', 0]]), 'a1')).toEqual({ nextUp: null, leadBy: null });
    expect(standingFacts(b, 'nobody')).toEqual({ nextUp: null, leadBy: null });
  });
});

describe('streakHistory (restart rebuild)', () => {
  it('replays score events in question order: correct extends, partial / incorrect / no answer end, polls are skipped', () => {
    const types: QuestionType[] = ['single', 'multi', 'poll', 'truefalse', 'multi'];
    const ev = (player_id: string, question_index: number, reason: ScoreEventRow['reason']): ScoreEventRow => ({ player_id, question_index, delta: 0, reason });
    const events = [
      ev('a', 4, 'partial'), // deliberately out of order
      ev('a', 0, 'correct'),
      ev('a', 1, 'correct'),
      ev('a', 2, 'no_answer'), // skipped a poll: no effect
      ev('a', 3, 'correct'),
      ev('b', 0, 'incorrect'),
      ev('b', 1, 'correct'),
      ev('b', 2, 'poll'),
      ev('b', 3, 'correct'),
      ev('b', 4, 'correct'),
      ev('late', 3, 'correct'), // joined late, then kicked before Q5: no event at the latest question
      ev('late', 2, 'poll'),
    ];
    const s = streakHistory(events, (i) => types[i], 4);
    expect(s.get('a')).toEqual({ streak: 0, bestStreak: 3, streakLost: 3 });
    expect(s.get('b')).toEqual({ streak: 3, bestStreak: 3, streakLost: 0 });
    expect(s.get('late')).toEqual({ streak: 1, bestStreak: 1, streakLost: 0 });
    // As seen right after Q4 was locked:
    expect(streakHistory(events.filter((e) => e.question_index <= 3), (i) => types[i], 3).get('a')).toEqual({ streak: 3, bestStreak: 3, streakLost: 0 });
  });
});

// ---------------------------------------------------------------------------
// Live game
// ---------------------------------------------------------------------------

describe('player feedback in a live game', () => {
  it('streaks, rank movement, next rank and lead are correct, consistent with the leaderboard and only sent after the reveal', async () => {
    const q1 = snapQuestion('single', { durationSec: 20, points: 1000 });
    const q2 = snapQuestion('single', { durationSec: 20, points: 1000 });
    const q3 = snapQuestion('poll', { options: ['Tea', 'Coffee'], durationSec: 20 });
    const q4 = snapQuestion('multi', { options: ['A', 'B', 'C', 'D'], correct: [0, 1], durationSec: 20, points: 1000 });
    const q5 = snapQuestion('truefalse', { durationSec: 20, points: 1000 });
    const g = await setup([q1, q2, q3, q4, q5]);
    const { attachHost, join, answerAt } = g.boot;
    const host = await attachHost();
    const ann = await join('Ann');
    const ben = await join('Ben');
    const cat = await join('Cat');
    const dan = await join('Dan');
    const players = [ann, ben, cat, dan];

    /** Feedback of every player once the reveal for question `i` arrived, plus the host's standings on the leaderboard. */
    async function revealAndBoard(i: number) {
      const reveals = await Promise.all(players.map((p) => p.state.until((v) => v.phase === 'REVEAL' && v.questionIndex === i)));
      await host.action('show_leaderboard');
      const lb = await host.state.until((v) => v.phase === 'LEADERBOARD' && v.questionIndex === i);
      const boards = await Promise.all(players.map((p) => p.state.until((v) => v.phase === 'LEADERBOARD' && v.questionIndex === i)));
      const standings = lb.standings!;
      players.forEach((p, k) => {
        const entry = standings.find((e) => e.playerId === p.playerId)!;
        // The same facts on the reveal and on the leaderboard, matching the shared standings.
        expect(boards[k].feedback).toEqual(reveals[k].feedback);
        expect(boards[k].feedback).toMatchObject({ rank: entry.rank, previousRank: entry.previousRank, streak: entry.streak, playerCount: 4, questionsLeft: 4 - i });
        expect(boards[k].feedback!.rank).toBe(boards[k].me.rank);
      });
      return { fb: Object.fromEntries(players.map((p, k) => [p.nickname, pick(reveals[k].feedback)])), standings, reveals };
    }

    // ---- Q1: Ann + Ben correct (tied first), Cat wrong, Dan silent.
    await host.action('start');
    let open = await ann.state.until((v) => v.phase === 'QUESTION_OPEN');
    expect(open.feedback).toBeNull();
    await answerAt(ann, open, [ids(q1)[0]]);
    await answerAt(ben, open, [ids(q1)[0]]);
    await answerAt(cat, open, [ids(q1)[1]]);
    await host.action('close');
    let r = await revealAndBoard(0);
    expect(r.fb).toEqual({
      Ann: { streak: 1, best: 1, lost: 0, rank: 1, prev: null, delta: null, nextUp: null, leadBy: null },
      Ben: { streak: 1, best: 1, lost: 0, rank: 1, prev: null, delta: null, nextUp: null, leadBy: null },
      Cat: { streak: 0, best: 0, lost: 0, rank: 3, prev: null, delta: null, nextUp: { rank: 1, nickname: 'Ann', pointsBehind: 1000 }, leadBy: null },
      Dan: { streak: 0, best: 0, lost: 0, rank: 3, prev: null, delta: null, nextUp: { rank: 1, nickname: 'Ann', pointsBehind: 1000 }, leadBy: null },
    });

    // ---- Q2: Ann correct (1000), Ben wrong, Cat correct but slower (750), Dan correct (1000).
    await host.action('next');
    open = await ann.state.until((v) => v.phase === 'QUESTION_OPEN' && v.questionIndex === 1);
    await answerAt(ann, open, [ids(q2)[0]]);
    await answerAt(ben, open, [ids(q2)[2]]);
    await answerAt(cat, open, [ids(q2)[0]], 10_000);
    await answerAt(dan, open, [ids(q2)[0]]);
    r = await revealAndBoard(1);
    expect(r.standings.map((e) => [e.nickname, e.score, e.rank, e.streak])).toEqual([
      ['Ann', 2000, 1, 2],
      ['Ben', 1000, 2, 0],
      ['Dan', 1000, 2, 1],
      ['Cat', 750, 4, 1],
    ]);
    expect(r.fb).toEqual({
      Ann: { streak: 2, best: 2, lost: 0, rank: 1, prev: 1, delta: 0, nextUp: null, leadBy: 1000 },
      Ben: { streak: 0, best: 1, lost: 0, rank: 2, prev: 1, delta: -1, nextUp: { rank: 1, nickname: 'Ann', pointsBehind: 1000 }, leadBy: null }, // a streak of 1 is not "lost"
      Cat: { streak: 1, best: 1, lost: 0, rank: 4, prev: 3, delta: -1, nextUp: { rank: 2, nickname: 'Ben', pointsBehind: 250 }, leadBy: null }, // tie at rank 2: first in display order
      Dan: { streak: 1, best: 1, lost: 0, rank: 2, prev: 3, delta: 1, nextUp: { rank: 1, nickname: 'Ann', pointsBehind: 1000 }, leadBy: null },
    });

    // ---- Q3 (poll): answering or not neither extends nor breaks a streak.
    await host.action('next');
    open = await ann.state.until((v) => v.phase === 'QUESTION_OPEN' && v.questionIndex === 2);
    await answerAt(ann, open, [ids(q3)[0]]);
    await answerAt(cat, open, [ids(q3)[1]]);
    await answerAt(dan, open, [ids(q3)[0]]);
    await host.action('close'); // Ben skipped the poll
    r = await revealAndBoard(2);
    expect(Object.fromEntries(Object.entries(r.fb).map(([n, f]) => [n, [f!.streak, f!.best, f!.lost, f!.delta]]))).toEqual({
      Ann: [2, 2, 0, 0],
      Ben: [0, 1, 0, 0],
      Cat: [1, 1, 0, 0],
      Dan: [1, 1, 0, 0],
    });

    // ---- Q4 (multi): Ann only half right → partial credit ENDS her streak of 2; Ben + Dan fully right; Cat selects everything.
    await host.action('next');
    open = await ann.state.until((v) => v.phase === 'QUESTION_OPEN' && v.questionIndex === 3);
    const [A, B, C, D] = ids(q4);
    await answerAt(ann, open, [A]); // 1000 × 0.5 × 0.5 × 1 = 250
    await answerAt(ben, open, [A, B]);
    await answerAt(cat, open, [A, B, C, D]);
    await answerAt(dan, open, [B, A]);
    r = await revealAndBoard(3);
    expect(r.reveals[0].result).toMatchObject({ outcome: 'partial', pointsAwarded: 250 });
    expect(r.standings.map((e) => [e.nickname, e.score, e.rank, e.streak])).toEqual([
      ['Ann', 2250, 1, 0],
      ['Ben', 2000, 2, 1],
      ['Dan', 2000, 2, 2],
      ['Cat', 750, 4, 0],
    ]);
    expect(r.fb).toEqual({
      Ann: { streak: 0, best: 2, lost: 2, rank: 1, prev: 1, delta: 0, nextUp: null, leadBy: 250 },
      Ben: { streak: 1, best: 1, lost: 0, rank: 2, prev: 2, delta: 0, nextUp: { rank: 1, nickname: 'Ann', pointsBehind: 250 }, leadBy: null },
      Cat: { streak: 0, best: 1, lost: 0, rank: 4, prev: 4, delta: 0, nextUp: { rank: 2, nickname: 'Ben', pointsBehind: 1250 }, leadBy: null },
      Dan: { streak: 2, best: 2, lost: 0, rank: 2, prev: 2, delta: 0, nextUp: { rank: 1, nickname: 'Ann', pointsBehind: 250 }, leadBy: null },
    });
    // Phones' top 5 carries the same streaks.
    expect(r.standings.map((e) => e.streak)).toEqual((await ann.state.until((v) => v.phase === 'LEADERBOARD')).leaderboardTop!.map((e: LeaderboardEntry) => e.streak));

    // ---- Q5: everyone right → finished: questionsLeft 0, feedback still there on the podium screen.
    await host.action('next');
    open = await ann.state.until((v) => v.phase === 'QUESTION_OPEN' && v.questionIndex === 4);
    for (const p of players) await answerAt(p, open, [ids(q5)[0]]);
    await host.state.until((v) => v.phase === 'REVEAL' && v.questionIndex === 4);
    await host.action('show_leaderboard');
    await host.action('finish');
    const fins = await Promise.all(players.map((p) => p.state.until((v) => v.phase === 'FINISHED')));
    expect(Object.fromEntries(players.map((p, k) => [p.nickname, [fins[k].feedback!.streak, fins[k].feedback!.bestStreak, fins[k].feedback!.questionsLeft]]))).toEqual({
      Ann: [1, 2, 0],
      Ben: [2, 2, 0],
      Cat: [1, 1, 0],
      Dan: [3, 3, 0],
    });

    // Secrecy / timing: feedback only in REVEAL / LEADERBOARD / FINISHED; host and display views never carry it.
    for (const p of players) {
      for (const m of p.state.msgs) {
        const shown = ['REVEAL', 'LEADERBOARD', 'FINISHED'].includes(m.view.phase);
        expect(m.view.feedback === null, `${p.nickname} ${m.event}/${m.view.phase}`).toBe(!shown);
      }
    }
    expect(host.state.msgs.every((m) => !('feedback' in m.view))).toBe(true);

    // Results API standings carry the final streaks too.
    const api = new ApiClient(g.srv.baseUrl);
    api.cookie = g.host.cookie;
    const results = await api.get<SessionResults>(`/api/sessions/${g.sessionId}/results`);
    expect(Object.fromEntries(results.body.standings.map((e) => [e.nickname, e.streak]))).toEqual({ Ann: 1, Ben: 2, Cat: 1, Dan: 3 });
  }, 30_000);

  it('a restart rebuilds streaks and feedback from the score history; kicked players drop out of everyone\'s ranking', async () => {
    const q1 = snapQuestion('single', { durationSec: 20 });
    const q2 = snapQuestion('single', { durationSec: 20 });
    const q3 = snapQuestion('multi', { options: ['A', 'B', 'C'], correct: [0, 1], durationSec: 20 });
    const q4 = snapQuestion('single', { durationSec: 20 });
    const g = await setup([q1, q2, q3, q4]);
    let host = await g.boot.attachHost();
    let ann = await g.boot.join('Ann');
    let ben = await g.boot.join('Ben');
    const kim = await g.boot.join('Kim');

    await host.action('start');
    let open = await ann.state.until((v) => v.phase === 'QUESTION_OPEN');
    for (const p of [ann, ben, kim]) await g.boot.answerAt(p, open, [ids(q1)[0]]);
    await host.state.until((v) => v.phase === 'REVEAL');
    await host.action('show_leaderboard');
    await host.action('next');
    open = await ann.state.until((v) => v.phase === 'QUESTION_OPEN' && v.questionIndex === 1);
    await g.boot.answerAt(ann, open, [ids(q2)[0]], 1000);
    await g.boot.answerAt(ben, open, [ids(q2)[1]]);
    await g.boot.answerAt(kim, open, [ids(q2)[0]]);
    await host.state.until((v) => v.phase === 'REVEAL' && v.questionIndex === 1);
    await host.action('show_leaderboard');
    await host.action('next');
    open = await ann.state.until((v) => v.phase === 'QUESTION_OPEN' && v.questionIndex === 2);
    await g.boot.answerAt(ann, open, [ids(q3)[0]]); // partial: ends Ann's streak of 2
    await g.boot.answerAt(ben, open, [ids(q3)[1], ids(q3)[0]]);
    await g.boot.answerAt(kim, open, [ids(q3)[0], ids(q3)[1]]);
    await host.state.until((v) => v.phase === 'REVEAL' && v.questionIndex === 2);
    expect(await emitAck(host.sock, 'host:kick', { sessionId: g.sessionId, playerId: kim.playerId })).toEqual({ ok: true });
    await host.action('show_leaderboard');
    const before = await host.state.until((v) => v.phase === 'LEADERBOARD' && v.questionIndex === 2 && v.standings!.length === 2);
    const annBefore = (await ann.state.until((v) => v.phase === 'LEADERBOARD' && v.feedback?.playerCount === 2)).feedback!;
    const benBefore = (await ben.state.until((v) => v.phase === 'LEADERBOARD' && v.feedback?.playerCount === 2)).feedback!;
    // Ann 1000 + 975 + 250 (partial) = 2225, Ben 1000 + 0 + 1000 = 2000; Kim (3000) was kicked.
    expect(before.standings!.map((e) => [e.nickname, e.score, e.rank, e.previousRank, e.streak])).toEqual([
      ['Ann', 2225, 1, 2, 0],
      ['Ben', 2000, 2, 3, 1],
    ]);
    expect(pick(annBefore)).toEqual({ streak: 0, best: 2, lost: 2, rank: 1, prev: 2, delta: 1, nextUp: null, leadBy: 225 });
    expect(pick(benBefore)).toEqual({ streak: 1, best: 1, lost: 0, rank: 2, prev: 3, delta: 1, nextUp: { rank: 1, nickname: 'Ann', pointsBehind: 225 }, leadBy: null });

    // ---- Restart during the leaderboard: identical standings and feedback.
    let boot = await g.restart();
    host = await boot.boot.attachHost();
    expect(host.state.last().standings).toEqual(before.standings);
    ann = await boot.boot.resume(ann);
    ben = await boot.boot.resume(ben);
    expect(ann.state.last().feedback).toEqual(annBefore);
    expect(ben.state.last().feedback).toEqual(benBefore);

    // ---- Restart again while Q4 is open: streaks keep counting from the rebuilt state.
    await host.action('next');
    open = await ann.state.until((v) => v.phase === 'QUESTION_OPEN' && v.questionIndex === 3);
    boot = await g.restart();
    host = await boot.boot.attachHost();
    ann = await boot.boot.resume(ann);
    ben = await boot.boot.resume(ben);
    const reopened = ann.state.last();
    expect(reopened.phase).toBe('QUESTION_OPEN');
    expect(reopened.feedback).toBeNull();
    await boot.boot.answerAt(ann, reopened, [ids(q4)[0]]);
    await boot.boot.answerAt(ben, reopened, [ids(q4)[0]]);
    const annRev = await ann.state.until((v) => v.phase === 'REVEAL' && v.questionIndex === 3);
    const benRev = await ben.state.until((v) => v.phase === 'REVEAL' && v.questionIndex === 3);
    expect([annRev.feedback!.streak, annRev.feedback!.bestStreak, annRev.feedback!.streakLost, annRev.feedback!.playerCount]).toEqual([1, 2, 0, 2]);
    expect([benRev.feedback!.streak, benRev.feedback!.bestStreak, benRev.feedback!.questionsLeft]).toEqual([2, 2, 0]);
  }, 30_000);
});
