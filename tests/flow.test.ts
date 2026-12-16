/**
 * End-to-end masterplan flow (same driver as `npm run demo`, smaller: 3 players, 3 questions):
 * owner registers → draft → questions → editor invite → collaborator redeems → collaborator adds
 * an image question (owner's editor socket gets the broadcast) → publish → launch → players join
 * by PIN → answer (incl. a partially correct multi-select answer) / reveal / leaderboard (streaks
 * and each phone's feedback checked) after every question → podium → results + CSV.
 *
 * The driver (scripts/lib/flow.ts) asserts every step over HTTP + Socket.IO; this suite adds
 * database-level checks of what the flow left behind.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { all, one } from '../server/db/db.ts';
import { runMasterplanFlow, type FlowPlayer, type FlowQuestion, type FlowResult } from '../scripts/lib/flow.ts';
import { startTestServer, type TestServer } from './helpers.ts';
import type { QuizSnapshot } from '../shared/types.ts';

const OWNER_QUESTIONS: FlowQuestion[] = [
  {
    type: 'single',
    prompt: 'Which planet is known as the Red Planet?',
    options: [{ text: 'Venus' }, { text: 'Mars', correct: true }, { text: 'Jupiter' }, { text: 'Saturn' }],
    durationSec: 10,
    points: 1000,
    explanation: 'Iron oxide dust gives Mars its red colour.',
  },
  {
    type: 'truefalse',
    prompt: 'An octopus has three hearts.',
    options: [{ text: 'True', correct: true }, { text: 'False' }],
    durationSec: 10,
    points: 1000,
    explanation: 'Two hearts serve the gills and one the body.',
  },
  {
    type: 'multi',
    prompt: 'Which of these animals are mammals?',
    options: [{ text: 'Dolphin', correct: true }, { text: 'Shark' }, { text: 'Bat', correct: true }, { text: 'Salmon' }],
    durationSec: 10,
    points: 1000,
    explanation: 'Dolphins and bats are mammals; sharks and salmon are fish.',
  },
];

const IMAGE_QUESTION: FlowQuestion = {
  type: 'single',
  prompt: 'Which of these shapes has the most sides?',
  options: [{ text: 'Triangle' }, { text: 'Square' }, { text: 'Hexagon', correct: true }],
  durationSec: 10,
  points: 1000,
  explanation: 'A hexagon has six sides.',
  imageDisplay: {
    stage: { fit: 'cover', zoom: 2, x: 25, y: 75, size: 'xlarge' },
    phone: { fit: 'cover', zoom: 1.5, x: 60, y: 40, size: 'large', show: true },
  },
};

// Q2: Cy skips, so the host has to close the question; Bea overtakes Cy on the leaderboard.
// Q3 (multi-select): Ari picks one of the two mammals → partial credit; Cy picks only a fish → 0.
const PLAYERS: FlowPlayer[] = [
  { nickname: 'Ari', plan: [{ pick: 'correct', delayMs: 30 }, { pick: 'wrong', delayMs: 60 }, { pick: 'partial', delayMs: 40 }, { pick: 'correct', delayMs: 150 }] },
  { nickname: 'Bea', plan: [{ pick: 'wrong', delayMs: 60 }, { pick: 'correct', delayMs: 30 }, { pick: 'correct', delayMs: 80 }, { pick: 'correct', delayMs: 90 }] },
  { nickname: 'Cy', plan: [{ pick: 'correct', delayMs: 250 }, { pick: 'skip', delayMs: 0 }, { pick: 'wrong', delayMs: 30 }, { pick: 'wrong', delayMs: 30 }] },
];

describe('masterplan end-to-end flow', () => {
  let srv: TestServer;
  let result: FlowResult;
  const lines: string[] = [];

  beforeAll(async () => {
    srv = await startTestServer();
    try {
      result = await runMasterplanFlow({
        baseUrl: srv.baseUrl,
        ownerQuestions: OWNER_QUESTIONS,
        imageQuestion: IMAGE_QUESTION,
        players: PLAYERS,
        expectRankMovement: true,
        timeoutMs: 10_000,
        log: (line) => lines.push(line),
      });
    } catch (err) {
      // Surface the step log so a failure shows exactly where the flow stopped.
      throw new Error(`${err instanceof Error ? err.message : String(err)}\n${lines.join('\n')}`);
    }
  }, 60_000);

  afterAll(async () => {
    await srv?.close();
  });

  it('completes every step of the journey', () => {
    expect(result.steps).toHaveLength(26);
    expect(lines.filter((l) => l.startsWith('✗'))).toEqual([]);
    expect(result.snapshotVersion).toBe(1);
    expect(result.outcomes.map((o) => o.closedBy)).toEqual(['auto', 'host', 'auto', 'auto']);
    expect(result.outcomes.map((o) => [o.answered, o.correct, o.partial])).toEqual([
      [3, 2, 0],
      [2, 1, 0],
      [3, 1, 1],
      [3, 2, 0],
    ]);
    expect(result.outcomes[2].partialNicknames).toEqual(['Ari']);
  });

  it('awards points per the formula and keeps cumulative scores, ranks and movement consistent', () => {
    const final = result.finalStandings;
    for (const e of final) {
      const sum = result.outcomes.reduce((s, o) => s + o.points[e.nickname], 0);
      expect(e.score).toBe(sum);
    }
    for (const o of result.outcomes) {
      for (const [nick, pts] of Object.entries(o.points)) {
        if (o.correctNicknames.includes(nick)) {
          expect(pts).toBeGreaterThanOrEqual(500); // correct: 50%..100% of 1000
          expect(pts).toBeLessThanOrEqual(1000);
        } else if (o.partialNicknames.includes(nick)) {
          expect(pts).toBeGreaterThan(0); // partial credit: always below the slowest full answer
          expect(pts).toBeLessThan(500);
        } else expect(pts).toBe(0);
      }
    }
    // Streaks after the last question: Ari's partial answer on Q3 ended her run; Bea is 3 in a row.
    expect(Object.fromEntries(final.map((e) => [e.nickname, e.streak]))).toEqual({ Ari: 1, Bea: 3, Cy: 0 });
    // After Q2 Bea (correct) passes Cy (skipped) — previousRank reflects the Q1 board.
    const q1 = result.outcomes[0].standings;
    const q2 = result.outcomes[1].standings;
    const bea2 = q2.find((e) => e.nickname === 'Bea')!;
    expect(bea2.previousRank).toBe(q1.find((e) => e.nickname === 'Bea')!.rank);
    expect(bea2.rank).toBeLessThan(bea2.previousRank!);
    expect(result.rankChanges).toBeGreaterThan(0);
    // Podium = everyone ranked 1..3 (all three players here), in display order.
    expect(result.podium.map((e) => e.nickname)).toEqual(final.map((e) => e.nickname));
    expect(result.results.standings.map((e) => e.score)).toEqual(final.map((e) => e.score));
  });

  it('exports a CSV with one row per player whose per-question points add up', () => {
    const rows = result.csv.replace(/^\uFEFF/, '').trim().split('\r\n');
    // Baseline positions kept (Rank, Nickname, Score, Correct, Q1…Q4); the Partial count is appended last.
    expect(rows[0]).toBe('Rank,Nickname,Score,Correct,Q1,Q2,Q3,Q4,Partial');
    expect(rows).toHaveLength(4);
    for (const row of rows.slice(1)) {
      const cells = row.split(',');
      expect(cells).toHaveLength(9);
      const perQuestion = cells.slice(4, 8).map(Number);
      expect(perQuestion.reduce((s, n) => s + n, 0)).toBe(Number(cells[2]));
      expect(cells[8]).toBe(cells[1] === 'Ari' ? '1' : '0');
    }
  });

  it('leaves consistent data behind: snapshot with images owned by the quiz, answers and scores reconciled', () => {
    const db = srv.app.ctx.db;
    const snap = one<{ content: string }>(db, 'SELECT content FROM quiz_snapshots WHERE quiz_id = ? AND version = 1', result.quizId);
    const snapshot = JSON.parse(snap!.content) as QuizSnapshot;
    expect(snapshot.questions.map((q) => q.type)).toEqual(['single', 'truefalse', 'multi', 'single']);
    const imageQ = snapshot.questions[3];
    expect(imageQ.imageKey).not.toBeNull();
    expect(imageQ.imageAlt).not.toBe('');
    // The image framing travelled editor → snapshot (the flow checked it reached the countdown and the phones).
    expect(imageQ.imageDisplay).toEqual(IMAGE_QUESTION.imageDisplay);
    expect(snapshot.questions[0].imageDisplay ?? null).toBeNull();
    expect(imageQ.options.every((o) => o.imageKey && o.imageAlt)).toBe(true);
    const mediaKeys = all<{ key: string }>(db, 'SELECT key FROM media WHERE quiz_id = ?', result.quizId).map((r) => r.key);
    expect(new Set(mediaKeys)).toEqual(new Set(result.imageKeys));
    expect([imageQ.imageKey, ...imageQ.options.map((o) => o.imageKey)].every((k) => mediaKeys.includes(k!))).toBe(true);

    const totals = one<{ players: number; answers: number; events: number; answerCount: number }>(
      db,
      `SELECT (SELECT SUM(total_score) FROM players WHERE session_id = ?) AS players,
              (SELECT SUM(awarded_points) FROM answers WHERE session_id = ?) AS answers,
              (SELECT SUM(delta) FROM score_events WHERE session_id = ?) AS events,
              (SELECT COUNT(*) FROM answers WHERE session_id = ?) AS answerCount`,
      result.sessionId,
      result.sessionId,
      result.sessionId,
      result.sessionId,
    )!;
    expect(totals.players).toBe(totals.answers);
    expect(totals.events).toBe(totals.answers);
    expect(totals.answerCount).toBe(11); // 3 + 2 + 3 + 3 answers
    const partial = one<{ reason: string; delta: number; accuracy: number; is_correct: number }>(
      db,
      `SELECT e.reason, e.delta, a.accuracy, a.is_correct FROM score_events e
       JOIN answers a ON a.session_id = e.session_id AND a.player_id = e.player_id AND a.question_index = e.question_index
       WHERE e.session_id = ? AND e.question_index = 2 AND e.reason = 'partial'`,
      result.sessionId,
    )!;
    expect(partial).toMatchObject({ reason: 'partial', accuracy: 0.5, is_correct: 0, delta: result.outcomes[2].points.Ari });
    const session = one<{ status: string; phase: string; theme: string }>(db, 'SELECT status, phase, theme FROM game_sessions WHERE id = ?', result.sessionId);
    // The flow launches without a theme, so the session stored the server default resolved at launch.
    expect(session).toEqual({ status: 'finished', phase: 'FINISHED', theme: expect.stringMatching(/^(classic|christmas)$/) });
  });
});
