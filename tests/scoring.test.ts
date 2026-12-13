import { describe, expect, it } from 'vitest';
import { buildLeaderboard, compareForDisplay, computePoints, isAnswerCorrect, rankPlayers } from '../shared/scoring.ts';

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
      { playerId: 'a', nickname: 'Ann', score: 1500, rank: 1, previousRank: 2, lastPoints: 800 },
      { playerId: 'b', nickname: 'Ben', score: 1500, rank: 1, previousRank: null, lastPoints: 1500 },
      { playerId: 'c', nickname: 'Cy', score: 700, rank: 3, previousRank: 1, lastPoints: 0 },
    ]);
  });
});
