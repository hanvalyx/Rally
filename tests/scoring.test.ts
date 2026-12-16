import { describe, expect, it } from 'vitest';
import {
  buildLeaderboard,
  compareForDisplay,
  computePoints,
  countSelection,
  EMPTY_STREAK,
  isAnswerCorrect,
  nextStreak,
  rankPlayers,
  scoreAnswer,
  type StreakState,
} from '../shared/scoring.ts';

describe('computePoints', () => {
  it('matches the masterplan example: 1000 base, 20 s question, 10 s left = 750', () => {
    expect(computePoints({ basePoints: 1000, durationMs: 20_000, responseMs: 10_000, correct: true })).toBe(750);
  });

  it('awards the full base for an instant correct answer and 50% at the deadline', () => {
    expect(computePoints({ basePoints: 1000, durationMs: 20_000, responseMs: 0, correct: true })).toBe(1000);
    expect(computePoints({ basePoints: 1000, durationMs: 20_000, responseMs: 20_000, correct: true })).toBe(500);
  });

  it('follows round(base * (0.5 + 0.5 * remaining / duration))', () => {
    expect(computePoints({ basePoints: 2000, durationMs: 30_000, responseMs: 7_500, correct: true })).toBe(1750);
    expect(computePoints({ basePoints: 1000, durationMs: 30_000, responseMs: 10_000, correct: true })).toBe(833); // 833.33
    expect(computePoints({ basePoints: 500, durationMs: 10_000, responseMs: 3_333, correct: true })).toBe(417); // 416.675
  });

  it('clamps remaining time to [0, duration]', () => {
    // Late (grace window) answers score as if received exactly at the deadline.
    expect(computePoints({ basePoints: 1000, durationMs: 20_000, responseMs: 25_000, correct: true })).toBe(500);
    // Negative response times (clock skew) can never exceed the base.
    expect(computePoints({ basePoints: 1000, durationMs: 20_000, responseMs: -5_000, correct: true })).toBe(1000);
  });

  it('gives 0 for incorrect, unscored (poll) and degenerate inputs', () => {
    expect(computePoints({ basePoints: 1000, durationMs: 20_000, responseMs: 1_000, correct: false })).toBe(0);
    expect(computePoints({ basePoints: 1000, durationMs: 20_000, responseMs: 1_000, correct: null })).toBe(0);
    expect(computePoints({ basePoints: 0, durationMs: 20_000, responseMs: 1_000, correct: true })).toBe(0);
    expect(computePoints({ basePoints: 1000, durationMs: 0, responseMs: 0, correct: true })).toBe(0);
  });
});

describe('isAnswerCorrect', () => {
  it('single / truefalse: exactly one selected and it is correct', () => {
    expect(isAnswerCorrect('single', ['a'], ['a'])).toBe(true);
    expect(isAnswerCorrect('single', ['b'], ['a'])).toBe(false);
    expect(isAnswerCorrect('single', ['a', 'b'], ['a'])).toBe(false);
    expect(isAnswerCorrect('single', [], ['a'])).toBe(false);
    expect(isAnswerCorrect('truefalse', ['t'], ['t'])).toBe(true);
    expect(isAnswerCorrect('truefalse', ['f'], ['t'])).toBe(false);
  });

  it('multi: all-or-nothing exact set match (order and duplicates ignored)', () => {
    expect(isAnswerCorrect('multi', ['a', 'c'], ['a', 'c'])).toBe(true);
    expect(isAnswerCorrect('multi', ['c', 'a'], ['a', 'c'])).toBe(true);
    expect(isAnswerCorrect('multi', ['a', 'a', 'c'], ['a', 'c'])).toBe(true);
    expect(isAnswerCorrect('multi', ['a'], ['a', 'c'])).toBe(false); // subset
    expect(isAnswerCorrect('multi', ['a', 'b', 'c'], ['a', 'c'])).toBe(false); // superset
    expect(isAnswerCorrect('multi', ['b', 'd'], ['a', 'c'])).toBe(false);
  });

  it('poll is unscored (null) and a question without correct options is never correct', () => {
    expect(isAnswerCorrect('poll', ['a'], [])).toBeNull();
    expect(isAnswerCorrect('poll', ['a'], ['a'])).toBeNull();
    expect(isAnswerCorrect('single', ['a'], [])).toBe(false);
  });
});

describe('ranking', () => {
  it('uses competition ranking: ties share a rank and the next score skips ("1, 1, 3")', () => {
    const ranked = rankPlayers([
      { playerId: 'p1', nickname: 'Ann', score: 900 },
      { playerId: 'p2', nickname: 'Bob', score: 1200 },
      { playerId: 'p3', nickname: 'Cat', score: 1200 },
      { playerId: 'p4', nickname: 'Dan', score: 0 },
      { playerId: 'p5', nickname: 'Eve', score: 0 },
    ]);
    expect(ranked.map((r) => [r.nickname, r.rank])).toEqual([
      ['Bob', 1],
      ['Cat', 1],
      ['Ann', 3],
      ['Dan', 4],
      ['Eve', 4],
    ]);
  });

  it('orders deterministically: score desc, then case-insensitive nickname, then playerId', () => {
    const players = [
      { playerId: 'z', nickname: 'bob', score: 100 },
      { playerId: 'y', nickname: 'Alice', score: 100 },
      { playerId: 'b', nickname: 'alice', score: 100 },
      { playerId: 'x', nickname: 'Carl', score: 300 },
    ];
    const expected = ['x', 'b', 'y', 'z'];
    expect(rankPlayers(players).map((p) => p.playerId)).toEqual(expected);
    // Input order must not matter.
    expect(rankPlayers([...players].reverse()).map((p) => p.playerId)).toEqual(expected);
    expect(compareForDisplay(players[1], players[2])).toBeGreaterThan(0); // same lower-cased name -> playerId 'b' first
  });

  it('buildLeaderboard carries previousRank (null when unranked) and lastPoints (default 0)', () => {
    const board = buildLeaderboard(
      [
        { playerId: 'a', nickname: 'Ann', score: 1500 },
        { playerId: 'b', nickname: 'Ben', score: 1500 },
        { playerId: 'c', nickname: 'Cy', score: 700 },
      ],
      new Map([
        ['a', 2],
        ['c', 1],
      ]),
      new Map([
        ['a', 800],
        ['b', 1500],
      ]),
    );
    expect(board).toEqual([
      { playerId: 'a', nickname: 'Ann', score: 1500, rank: 1, previousRank: 2, lastPoints: 800, streak: 0 },
      { playerId: 'b', nickname: 'Ben', score: 1500, rank: 1, previousRank: null, lastPoints: 1500, streak: 0 },
      { playerId: 'c', nickname: 'Cy', score: 700, rank: 3, previousRank: 1, lastPoints: 0, streak: 0 },
    ]);
    // Streaks are carried for every entry (default 0).
    const withStreaks = buildLeaderboard([{ playerId: 'a', nickname: 'Ann', score: 1 }, { playerId: 'b', nickname: 'Ben', score: 0 }], new Map(), new Map(), new Map([['a', 3]]));
    expect(withStreaks.map((e) => [e.playerId, e.streak])).toEqual([
      ['a', 3],
      ['b', 0],
    ]);
  });
});

// ---------------------------------------------------------------------------
// Partial credit (enhancement 1)
// ---------------------------------------------------------------------------

/** A question with K correct options c0..c(K-1) and W wrong options w0..w(W-1). */
function question(K: number, W: number) {
  const correct = Array.from({ length: K }, (_, i) => `c${i}`);
  const wrong = Array.from({ length: W }, (_, i) => `w${i}`);
  return { correct, wrong, all: [...correct, ...wrong], optionCount: K + W };
}

/** Every non-empty subset of `ids`. */
function subsets(ids: readonly string[]): string[][] {
  const out: string[][] = [];
  for (let mask = 1; mask < 1 << ids.length; mask++) out.push(ids.filter((_, i) => mask & (1 << i)));
  return out;
}

const D = 20_000;
const multi = (K: number, W: number, selectedIds: string[], responseMs: number, basePoints = 1000) => {
  const q = question(K, W);
  return scoreAnswer({ type: 'multi', selectedIds, correctIds: q.correct, optionCount: q.optionCount, basePoints, durationMs: D, responseMs });
};

describe('scoreAnswer: single / true-false / poll are unchanged', () => {
  it('single and true/false: exactly computePoints + isAnswerCorrect at every speed and base', () => {
    for (const type of ['single', 'truefalse'] as const) {
      const correctIds = ['a'];
      const optionCount = type === 'truefalse' ? 2 : 4;
      for (const basePoints of [0, 1, 7, 10, 500, 1000, 2000, 5000]) {
        for (let responseMs = -1000; responseMs <= D + 3000; responseMs += 250) {
          const right = scoreAnswer({ type, selectedIds: ['a'], correctIds, optionCount, basePoints, durationMs: D, responseMs });
          expect(right).toEqual({
            outcome: 'correct',
            accuracy: 1,
            points: computePoints({ basePoints, durationMs: D, responseMs, correct: true }),
            correctSelected: 1,
            correctTotal: 1,
            wrongSelected: 0,
          });
          const wrong = scoreAnswer({ type, selectedIds: ['b'], correctIds, optionCount, basePoints, durationMs: D, responseMs });
          expect(wrong).toEqual({ outcome: 'incorrect', accuracy: 0, points: 0, correctSelected: 0, correctTotal: 1, wrongSelected: 1 });
        }
      }
    }
    // Two picks on a single-answer question are wrong (as before), even if one of them is right.
    expect(scoreAnswer({ type: 'single', selectedIds: ['a', 'b'], correctIds: ['a'], optionCount: 4, basePoints: 1000, durationMs: D, responseMs: 0 })).toMatchObject({
      outcome: 'incorrect',
      points: 0,
    });
  });

  it('matches the masterplan example (1000 base, 20 s, 10 s left = 750)', () => {
    expect(scoreAnswer({ type: 'single', selectedIds: ['a'], correctIds: ['a'], optionCount: 4, basePoints: 1000, durationMs: 20_000, responseMs: 10_000 }).points).toBe(750);
  });

  it('polls are unscored', () => {
    expect(scoreAnswer({ type: 'poll', selectedIds: ['a'], correctIds: [], optionCount: 3, basePoints: 0, durationMs: D, responseMs: 0 })).toEqual({
      outcome: 'poll',
      accuracy: 0,
      points: 0,
      correctSelected: 0,
      correctTotal: 0,
      wrongSelected: 0,
    });
  });
});

describe('scoreAnswer: multi-select partial credit', () => {
  it('a fully correct selection earns exactly today\'s full credit (order and duplicates ignored)', () => {
    for (let responseMs = 0; responseMs <= D; responseMs += 500) {
      const full = multi(2, 2, ['c1', 'c0', 'c1'], responseMs);
      expect(full).toEqual({
        outcome: 'correct',
        accuracy: 1,
        points: computePoints({ basePoints: 1000, durationMs: D, responseMs, correct: true }),
        correctSelected: 2,
        correctTotal: 2,
        wrongSelected: 0,
      });
    }
  });

  it('follows accuracy = clamp(c/K - w/W, 0, 1) and points = round(base * 0.5 * accuracy * (0.75 + 0.25 * speed))', () => {
    // K=2, W=2: one of two correct, no wrong → 0.5
    expect(multi(2, 2, ['c0'], 0)).toEqual({ outcome: 'partial', accuracy: 0.5, points: 250, correctSelected: 1, correctTotal: 2, wrongSelected: 0 });
    expect(multi(2, 2, ['c0'], D).points).toBe(188); // 187.5 rounds half up
    expect(multi(2, 2, ['c0'], D / 2).points).toBe(219); // 218.75
    expect(multi(2, 2, ['c0'], D + 5000).points).toBe(188); // late (grace window) = at the deadline
    // K=3, W=1: two of three correct (the demo question), base 2000
    const twoOfThree = multi(3, 1, ['c0', 'c2'], 0, 2000);
    expect(twoOfThree.outcome).toBe('partial');
    expect(twoOfThree.accuracy).toBeCloseTo(2 / 3, 12);
    expect(twoOfThree.points).toBe(667);
    // K=1, W=3: the correct one plus one wrong → 1 - 1/3
    const plusWrong = multi(1, 3, ['c0', 'w1'], 0);
    expect(plusWrong).toMatchObject({ outcome: 'partial', correctSelected: 1, correctTotal: 1, wrongSelected: 1 });
    expect(plusWrong.accuracy).toBeCloseTo(2 / 3, 12);
    expect(plusWrong.points).toBe(333);
    // Penalties can cancel the credit entirely: 1 of 2 correct and 1 of 2 wrong → 0.5 - 0.5 = 0.
    expect(multi(2, 2, ['c0', 'w0'], 0)).toEqual({ outcome: 'incorrect', accuracy: 0, points: 0, correctSelected: 1, correctTotal: 2, wrongSelected: 1 });
    // Only wrong options → clamped at 0.
    expect(multi(2, 2, ['w0', 'w1'], 0)).toMatchObject({ outcome: 'incorrect', accuracy: 0, points: 0, correctSelected: 0, wrongSelected: 2 });
  });

  it('selecting every option scores 0 whenever the question has a wrong option', () => {
    for (let N = 2; N <= 6; N++) {
      for (let K = 1; K < N; K++) {
        const q = question(K, N - K);
        for (const responseMs of [0, D / 2, D]) {
          expect(multi(K, N - K, q.all, responseMs), `K=${K} N=${N}`).toMatchObject({ outcome: 'incorrect', accuracy: 0, points: 0 });
        }
      }
    }
  });

  it('K = N (every option correct): no wrong options to penalise, so all = full credit and fewer = partial', () => {
    expect(multi(3, 0, ['c0', 'c1', 'c2'], 0)).toMatchObject({ outcome: 'correct', accuracy: 1, points: 1000 });
    const two = multi(3, 0, ['c0', 'c1'], 0);
    expect(two.outcome).toBe('partial');
    expect(two.accuracy).toBeCloseTo(2 / 3, 12);
    expect(two.points).toBe(333);
  });

  it('a partial answer, however fast, never beats a fully correct one, however slow (every subset, N <= 6)', () => {
    for (let N = 2; N <= 6; N++) {
      for (let K = 1; K <= N; K++) {
        const q = question(K, N - K);
        const partials = subsets(q.all)
          .map((sel) => ({ sel, fast: multi(K, N - K, sel, 0, 1000) }))
          .filter((s) => s.fast.outcome === 'partial');
        for (const base of [10, 100, 999, 1000, 2000, 5000]) {
          const slowestFull = multi(K, N - K, q.correct, D + 10_000, base).points; // later than the deadline
          for (const { sel } of partials) {
            const fastestPartial = multi(K, N - K, sel, -5000, base).points; // even with clock skew
            expect(fastestPartial, `K=${K} N=${N} base=${base} sel=${sel}`).toBeLessThan(slowestFull);
            expect(fastestPartial).toBeLessThan(base * 0.5);
          }
        }
        // Tiny bases: rounding can make them equal, but a partial answer still never scores MORE.
        for (let base = 0; base < 10; base++) {
          const slowestFull = multi(K, N - K, q.correct, D, base).points;
          for (const { sel } of partials) expect(multi(K, N - K, sel, 0, base).points).toBeLessThanOrEqual(slowestFull);
        }
      }
    }
  });

  it('more correct picks (same wrong picks) never earn fewer points; strictly more once credit is positive', () => {
    for (let N = 2; N <= 6; N++) {
      for (let K = 1; K <= N; K++) {
        const W = N - K;
        const q = question(K, W);
        for (let w = 0; w <= W; w++) {
          for (const responseMs of [0, D / 3, D]) {
            let prev = -1;
            let prevAcc = -1;
            for (let c = 0; c <= K; c++) {
              const sel = [...q.correct.slice(0, c), ...q.wrong.slice(0, w)];
              if (sel.length === 0) continue;
              const s = multi(K, W, sel, responseMs);
              expect(s.accuracy).toBeGreaterThanOrEqual(prevAcc);
              expect(s.points).toBeGreaterThanOrEqual(prev);
              if (prevAcc > 0) expect(s.points, `K=${K} W=${W} c=${c} w=${w}`).toBeGreaterThan(prev);
              prev = s.points;
              prevAcc = s.accuracy;
            }
          }
        }
      }
    }
  });

  it('more wrong picks (same correct picks) never earn more points', () => {
    for (let K = 1; K <= 5; K++) {
      for (let W = 1; W <= 6 - K; W++) {
        const q = question(K, W);
        for (let c = 1; c <= K; c++) {
          let prev = Infinity;
          for (let w = 0; w <= W; w++) {
            const points = multi(K, W, [...q.correct.slice(0, c), ...q.wrong.slice(0, w)], 0).points;
            expect(points).toBeLessThanOrEqual(prev);
            prev = points;
          }
        }
      }
    }
  });

  it('speed still matters for partial credit: faster never earns less', () => {
    let prev = Infinity;
    for (let responseMs = 0; responseMs <= D; responseMs += 1000) {
      const points = multi(2, 2, ['c0'], responseMs).points;
      expect(points).toBeLessThanOrEqual(prev);
      prev = points;
    }
    expect(multi(2, 2, ['c0'], 0).points).toBeGreaterThan(multi(2, 2, ['c0'], D).points);
  });

  it('random guessing is worth less than guessing on a single-answer question with the same options', () => {
    for (let N = 2; N <= 6; N++) {
      for (let K = 1; K < N; K++) {
        const all = subsets(question(K, N - K).all);
        const average = all.reduce((sum, sel) => sum + multi(K, N - K, sel, 0).points, 0) / all.length;
        expect(average, `K=${K} N=${N}`).toBeLessThan(1000 / N);
      }
    }
  });

  it('degenerate inputs: base 0, zero duration and no correct options', () => {
    expect(multi(2, 2, ['c0'], 0, 0)).toMatchObject({ outcome: 'partial', accuracy: 0.5, points: 0 });
    expect(multi(2, 2, ['c0', 'c1'], 0, 0)).toMatchObject({ outcome: 'correct', points: 0 });
    expect(scoreAnswer({ type: 'multi', selectedIds: ['c0'], correctIds: ['c0', 'c1'], optionCount: 4, basePoints: 1000, durationMs: 0, responseMs: 0 })).toMatchObject({
      outcome: 'partial',
      points: 0,
    });
    expect(scoreAnswer({ type: 'multi', selectedIds: ['a'], correctIds: [], optionCount: 3, basePoints: 1000, durationMs: D, responseMs: 0 })).toMatchObject({
      outcome: 'incorrect',
      points: 0,
    });
    // Ids outside the option count (the server rejects them first) still count as wrong picks.
    expect(scoreAnswer({ type: 'multi', selectedIds: ['c0', 'c1', 'zz'], correctIds: ['c0', 'c1'], optionCount: 2, basePoints: 1000, durationMs: D, responseMs: 0 })).toMatchObject({
      outcome: 'incorrect',
      points: 0,
    });
  });

  it('countSelection reports what a selection contains', () => {
    expect(countSelection('multi', ['a', 'x', 'a'], ['a', 'b'])).toEqual({ correctSelected: 1, correctTotal: 2, wrongSelected: 1 });
    expect(countSelection('multi', [], ['a', 'b'])).toEqual({ correctSelected: 0, correctTotal: 2, wrongSelected: 0 });
    expect(countSelection('single', ['a'], ['a'])).toEqual({ correctSelected: 1, correctTotal: 1, wrongSelected: 0 });
    expect(countSelection('truefalse', ['f'], ['t'])).toEqual({ correctSelected: 0, correctTotal: 1, wrongSelected: 1 });
    expect(countSelection('poll', ['a'], [])).toEqual({ correctSelected: 0, correctTotal: 0, wrongSelected: 0 });
  });
});

describe('nextStreak', () => {
  it('fully correct extends; partial, wrong and no answer end it; polls neither extend nor end it', () => {
    let s: StreakState = EMPTY_STREAK;
    s = nextStreak(s, 'single', 'correct');
    expect(s).toEqual({ streak: 1, bestStreak: 1, streakLost: 0 });
    s = nextStreak(s, 'multi', 'correct');
    s = nextStreak(s, 'truefalse', 'correct');
    expect(s).toEqual({ streak: 3, bestStreak: 3, streakLost: 0 });
    s = nextStreak(s, 'poll', 'poll');
    expect(s).toEqual({ streak: 3, bestStreak: 3, streakLost: 0 });
    s = nextStreak(s, 'poll', 'no_answer'); // skipping a poll does not break it either
    expect(s).toEqual({ streak: 3, bestStreak: 3, streakLost: 0 });
    s = nextStreak(s, 'multi', 'partial');
    expect(s).toEqual({ streak: 0, bestStreak: 3, streakLost: 3 });
    s = nextStreak(s, 'single', 'correct');
    expect(s).toEqual({ streak: 1, bestStreak: 3, streakLost: 0 });
    s = nextStreak(s, 'single', 'no_answer'); // a streak of 1 is not reported as lost
    expect(s).toEqual({ streak: 0, bestStreak: 3, streakLost: 0 });
    s = nextStreak(nextStreak(nextStreak(s, 'single', 'correct'), 'single', 'correct'), 'single', 'incorrect');
    expect(s).toEqual({ streak: 0, bestStreak: 3, streakLost: 2 });
    expect(nextStreak(s, 'single', 'incorrect').streakLost).toBe(0);
  });
});
