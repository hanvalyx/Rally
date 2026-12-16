/**
 * Phone feedback messages (enhancement 5, client/src/game-ui/feedback.ts): every branch of the
 * outcome / streak / rank-change / chase / lead / encouragement / finished lines, ties, first
 * place, multi-select partial credit, and the deterministic wording.
 */
import { describe, expect, it } from 'vitest';
import type { GamePhase, LeaderboardEntry, PlayerFeedback, PlayerResult, PlayerView, PublicQuestion } from '../../shared/types.ts';
import {
  BADGE_STREAK,
  chaseMessage,
  encouragementBucket,
  encouragementMessage,
  ENCOURAGEMENTS,
  feedbackPhase,
  feedbackSeed,
  finishedMessage,
  leaderboardFeedback,
  leadMessage,
  ON_FIRE_STREAK,
  outcomeOf,
  outcomeSummary,
  pickVariant,
  rankChangeMessage,
  revealFeedback,
  streakMessage,
  type EncouragementBucket,
  type FeedbackMessage,
} from '../../client/src/game-ui/feedback.ts';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function facts(over: Partial<PlayerFeedback> = {}): PlayerFeedback {
  return {
    streak: 0,
    bestStreak: 0,
    streakLost: 0,
    rank: 2,
    previousRank: 2,
    rankDelta: 0,
    nextUp: { rank: 1, nickname: 'Sam', pointsBehind: 120 },
    leadBy: null,
    playerCount: 6,
    questionsLeft: 3,
    ...over,
  };
}

function result(over: Partial<PlayerResult> = {}): PlayerResult {
  return {
    correct: true,
    outcome: 'correct',
    accuracy: 1,
    correctSelected: 1,
    correctTotal: 1,
    wrongSelected: 0,
    answered: true,
    pointsAwarded: 900,
    correctOptionIds: ['o0'],
    explanation: '',
    ...over,
  };
}

const entry = (id: string, rank: number, score: number, streak = 0): LeaderboardEntry => ({
  playerId: id,
  nickname: `Nick ${id}`,
  score,
  rank,
  previousRank: rank,
  lastPoints: 0,
  streak,
});

function question(over: Partial<PublicQuestion> = {}): PublicQuestion {
  return {
    id: 'q1',
    index: 1,
    total: 5,
    type: 'single',
    prompt: 'Which?',
    imageUrl: null,
    imageAlt: '',
    durationSec: 20,
    points: 1000,
    scored: true,
    options: [],
    imageDisplay: null,
    ...over,
  };
}

interface ViewOpts {
  feedback?: Partial<PlayerFeedback> | null;
  result?: Partial<PlayerResult> | null;
  score?: number;
  top?: LeaderboardEntry[] | null;
  phase?: GamePhase;
  questionIndex?: number;
  playerId?: string;
  sessionId?: string;
  question?: PublicQuestion | null;
}

function view(o: ViewOpts = {}): PlayerView {
  const fb = o.feedback === null ? null : facts(o.feedback ?? {});
  return {
    role: 'player',
    theme: 'classic',
    sessionId: o.sessionId ?? 'sess-1',
    quizTitle: 'Quiz',
    phase: o.phase ?? 'LEADERBOARD',
    pausedFrom: null,
    questionIndex: o.questionIndex ?? 1,
    totalQuestions: 5,
    question: o.question === undefined ? question() : o.question,
    countdownEndsAt: null,
    deadline: null,
    pausedRemainingMs: null,
    playerCount: fb?.playerCount ?? 6,
    me: { playerId: o.playerId ?? 'me', nickname: 'Me', score: o.score ?? 1500, rank: fb?.rank ?? null, previousRank: fb?.previousRank ?? null },
    myAnswer: null,
    result: o.result === null ? null : result(o.result ?? {}),
    leaderboardTop: o.top === undefined ? null : o.top,
    feedback: fb,
  };
}

const text = (m: FeedbackMessage | null) => m?.text ?? null;

// ---------------------------------------------------------------------------
// Phases
// ---------------------------------------------------------------------------

describe('feedbackPhase', () => {
  it('only after a question: REVEAL, LEADERBOARD and FINISHED — never while answering', () => {
    expect(['REVEAL', 'LEADERBOARD', 'FINISHED'].every((p) => feedbackPhase(p as GamePhase))).toBe(true);
    for (const p of ['LOBBY', 'COUNTDOWN', 'QUESTION_OPEN', 'ANSWER_LOCKED', 'PAUSED', 'CANCELLED'] as GamePhase[]) {
      expect(feedbackPhase(p)).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// Outcome
// ---------------------------------------------------------------------------

describe('outcomeSummary', () => {
  it('single answer correct: "Correct!" with no detail', () => {
    expect(outcomeSummary(result())).toEqual({ outcome: 'correct', title: 'Correct!', detail: null });
  });

  it('multi-select fully correct names how many were found', () => {
    expect(outcomeSummary(result({ correctSelected: 3, correctTotal: 3 })).detail).toBe('You found all 3 correct answers');
    expect(outcomeSummary(result({ correctSelected: 4, correctTotal: 4 })).detail).toBe('You found all 4 correct answers');
  });

  it('multi-select fully correct with two correct answers reads naturally ("both", not "all 2")', () => {
    const s = outcomeSummary(result({ correctSelected: 2, correctTotal: 2 }));
    expect(s).toEqual({ outcome: 'correct', title: 'Correct!', detail: 'You found both correct answers' });
    expect(s.detail).not.toContain('all 2');
  });

  it('partial credit: "Partly right!" with "1 of 2 correct"', () => {
    const s = outcomeSummary(result({ correct: false, outcome: 'partial', accuracy: 0.5, correctSelected: 1, correctTotal: 2, pointsAwarded: 300 }));
    expect(s).toEqual({ outcome: 'partial', title: 'Partly right!', detail: '1 of 2 correct' });
  });

  it('partial credit mentions wrong picks (singular and plural)', () => {
    const one = result({ correct: false, outcome: 'partial', correctSelected: 2, correctTotal: 3, wrongSelected: 1 });
    expect(outcomeSummary(one).detail).toBe('2 of 3 correct · 1 wrong pick');
    const two = result({ correct: false, outcome: 'partial', correctSelected: 3, correctTotal: 3, wrongSelected: 2 });
    expect(outcomeSummary(two).detail).toBe('3 of 3 correct · 2 wrong picks');
  });

  it('incorrect multi-select where wrong picks cancelled the right ones explains the 0 points', () => {
    const s = outcomeSummary(result({ correct: false, outcome: 'incorrect', accuracy: 0, correctSelected: 1, correctTotal: 2, wrongSelected: 1, pointsAwarded: 0 }));
    expect(s.title).toBe('Not quite');
    expect(s.detail).toBe('1 of 2 correct, but the wrong pick cancelled it out');
    const plural = outcomeSummary(result({ correct: false, outcome: 'incorrect', correctSelected: 1, correctTotal: 2, wrongSelected: 2 }));
    expect(plural.detail).toBe('1 of 2 correct, but the wrong picks cancelled it out');
  });

  it('plain incorrect, no answer and poll keep the original wording', () => {
    expect(outcomeSummary(result({ correct: false, outcome: 'incorrect', correctSelected: 0 }))).toEqual({ outcome: 'incorrect', title: 'Not quite', detail: null });
    expect(outcomeSummary(result({ correct: false, outcome: 'no_answer', answered: false, correctSelected: 0 }))).toEqual({
      outcome: 'no_answer',
      title: 'No answer',
      detail: 'Time ran out before you answered.',
    });
    expect(outcomeSummary(result({ correct: null, outcome: 'poll' })).title).toBe('Thanks for voting!');
  });

  it('an unscored question is always a poll', () => {
    expect(outcomeOf(result(), false)).toBe('poll');
    expect(outcomeOf(result({ correct: null }))).toBe('poll');
  });

  it('views without an outcome (older server) fall back to correct / answered', () => {
    const legacy = (r: Partial<PlayerResult>) => ({ ...result(r), outcome: undefined }) as unknown as PlayerResult;
    expect(outcomeOf(legacy({ correct: true }))).toBe('correct');
    expect(outcomeOf(legacy({ correct: false }))).toBe('incorrect');
    expect(outcomeOf(legacy({ correct: false, answered: false }))).toBe('no_answer');
  });
});

// ---------------------------------------------------------------------------
// Streak
// ---------------------------------------------------------------------------

describe('streakMessage', () => {
  it('a single correct answer is not a streak yet', () => {
    expect(streakMessage(facts({ streak: 1 }), 'correct')).toBeNull();
  });

  it('2–4 in a row: "N correct answers in a row!"', () => {
    expect(text(streakMessage(facts({ streak: 2 }), 'correct'))).toBe('2 correct answers in a row!');
    const m = streakMessage(facts({ streak: 3 }), 'correct');
    expect(m).toEqual({ kind: 'streak', text: '3 correct answers in a row!', icon: 'flame', tone: 'flare' });
  });

  it(`${ON_FIRE_STREAK}+ in a row: "You're on fire!"`, () => {
    expect(text(streakMessage(facts({ streak: 5 }), 'correct'))).toBe("You're on fire! 5-answer streak!");
    expect(text(streakMessage(facts({ streak: 8 }), 'correct'))).toBe("You're on fire! 8-answer streak!");
  });

  it('partial credit ends a streak and says why', () => {
    const m = streakMessage(facts({ streak: 0, streakLost: 3 }), 'partial');
    expect(m?.kind).toBe('streak_lost');
    expect(m?.icon).toBe('flame-out');
    expect(m?.text).toBe('Your 3-answer streak ended — only fully correct answers keep it going.');
  });

  it('a wrong answer or no answer ends a streak of 2+ (with "start a new one" only if questions are left)', () => {
    expect(text(streakMessage(facts({ streakLost: 4, questionsLeft: 2 }), 'incorrect'))).toBe('Your 4-answer streak ended. Start a new one!');
    expect(text(streakMessage(facts({ streakLost: 2, questionsLeft: 0 }), 'no_answer'))).toBe('Your 2-answer streak ended.');
  });

  it('losing a streak of 0 or 1 is not worth a line', () => {
    expect(streakMessage(facts({ streakLost: 0 }), 'incorrect')).toBeNull();
    expect(streakMessage(facts({ streakLost: 1 }), 'partial')).toBeNull();
  });

  it('polls neither extend nor end a streak', () => {
    expect(streakMessage(facts({ streak: 4 }), 'poll')).toBeNull();
    expect(streakMessage(facts({ streakLost: 4 }), 'poll')).toBeNull();
  });

  it('revealFeedback: the streak line for the view, nothing without facts or a result', () => {
    expect(revealFeedback(view({ phase: 'REVEAL', feedback: { streak: 3 } })).map((m) => m.text)).toEqual(['3 correct answers in a row!']);
    expect(revealFeedback(view({ phase: 'REVEAL', feedback: null }))).toEqual([]);
    expect(revealFeedback(view({ phase: 'REVEAL', result: null, feedback: { streak: 3 } }))).toEqual([]);
    // Partial credit uses the result's outcome.
    const partial = view({ phase: 'REVEAL', result: { correct: false, outcome: 'partial' }, feedback: { streakLost: 2 } });
    expect(revealFeedback(partial)[0].kind).toBe('streak_lost');
    // Unscored question → poll → no streak line even with a streak running.
    expect(revealFeedback(view({ phase: 'REVEAL', question: question({ scored: false }), feedback: { streak: 4 } }))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Rank change
// ---------------------------------------------------------------------------

describe('rankChangeMessage', () => {
  it('climbed', () => {
    expect(rankChangeMessage(view({ feedback: { rank: 3, previousRank: 5, rankDelta: 2 } }))).toEqual({
      kind: 'rank',
      text: 'You climbed 2 places!',
      icon: 'up',
      tone: 'good',
    });
    expect(text(rankChangeMessage(view({ feedback: { rank: 1, previousRank: 2, rankDelta: 1 } })))).toBe('You climbed 1 place!');
  });

  it('dropped', () => {
    const m = rankChangeMessage(view({ feedback: { rank: 3, previousRank: 2, rankDelta: -1 } }));
    expect(m?.text).toBe('You dropped 1 place.');
    expect(m?.icon).toBe('down');
    expect(text(rankChangeMessage(view({ feedback: { rank: 6, previousRank: 3, rankDelta: -3 } })))).toBe('You dropped 3 places.');
  });

  it('holding (incl. first place)', () => {
    expect(text(rankChangeMessage(view({ feedback: { rank: 2, previousRank: 2, rankDelta: 0 } })))).toBe('Holding strong at 2nd place!');
    expect(text(rankChangeMessage(view({ feedback: { rank: 1, previousRank: 1, rankDelta: 0, nextUp: null, leadBy: 50 } })))).toBe(
      'Holding strong at 1st place!',
    );
    expect(text(rankChangeMessage(view({ feedback: { rank: 23, previousRank: 23, rankDelta: 0 } })))).toBe('Holding strong at 23rd place!');
  });

  it('holding while tied (tie visible in the top 5)', () => {
    const top = [entry('a', 1, 900), entry('b', 2, 800), entry('me', 3, 700), entry('c', 3, 700), entry('d', 5, 100)];
    expect(text(rankChangeMessage(view({ top, feedback: { rank: 3, previousRank: 3, rankDelta: 0 } })))).toBe('Holding strong — tied for 3rd!');
  });

  it('first rank ever: on the board', () => {
    expect(text(rankChangeMessage(view({ feedback: { rank: 4, previousRank: null, rankDelta: null } })))).toBe("You're on the board!");
  });

  it('no line with 0 points (everyone shares 1st), without a rank, or without facts', () => {
    expect(rankChangeMessage(view({ score: 0, feedback: { rank: 1, previousRank: 1, rankDelta: 0 } }))).toBeNull();
    expect(rankChangeMessage(view({ feedback: { rank: null, previousRank: null, rankDelta: null } }))).toBeNull();
    expect(rankChangeMessage(view({ feedback: null }))).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Chase / lead
// ---------------------------------------------------------------------------

describe('chaseMessage', () => {
  it('a catchable gap names the player to chase', () => {
    const m = chaseMessage(view({ feedback: { rank: 4, nextUp: { rank: 3, nickname: 'Sam', pointsBehind: 120 } } }));
    expect(m).toEqual({ kind: 'chase', text: 'Only 120 points behind Sam in 3rd!', icon: 'target', tone: 'flare' });
  });

  it('when the next rank is shared (visible tie) it names the place instead', () => {
    const top = [entry('a', 1, 900), entry('b', 2, 800), entry('c', 3, 700), entry('d', 3, 700), entry('me', 5, 580)];
    expect(text(chaseMessage(view({ top, feedback: { rank: 5, nextUp: { rank: 3, nickname: 'Nick c', pointsBehind: 120 } } })))).toBe(
      'Only 120 points behind 3rd place!',
    );
  });

  it('one point uses the singular', () => {
    expect(text(chaseMessage(view({ feedback: { nextUp: { rank: 1, nickname: 'Ana', pointsBehind: 1 } } })))).toBe('Only 1 point behind Ana in 1st!');
  });

  it('a gap bigger than one question is stated without "Only"', () => {
    const m = chaseMessage(view({ feedback: { rank: 3, nextUp: { rank: 2, nickname: 'Sam', pointsBehind: 1500 } } }));
    expect(m?.text).toBe('1,500 points behind Sam in 2nd.');
    expect(m?.tone).toBe('neutral');
  });

  it('"one question" is the current question\'s points', () => {
    const v = view({ question: question({ points: 2000 }), feedback: { rank: 3, nextUp: { rank: 2, nickname: 'Sam', pointsBehind: 1500 } } });
    expect(text(chaseMessage(v))).toBe('Only 1,500 points behind Sam in 2nd!');
  });

  it('after the last question there is no "Only"', () => {
    expect(text(chaseMessage(view({ feedback: { questionsLeft: 0, nextUp: { rank: 1, nickname: 'Sam', pointsBehind: 120 } } })))).toBe(
      '120 points behind Sam in 1st.',
    );
  });

  it('nothing to chase in first place', () => {
    expect(chaseMessage(view({ feedback: { rank: 1, nextUp: null, leadBy: 230 } }))).toBeNull();
    expect(chaseMessage(view({ feedback: null }))).toBeNull();
  });
});

describe('leadMessage', () => {
  it('first with a lead', () => {
    expect(leadMessage(view({ feedback: { rank: 1, nextUp: null, leadBy: 230 } }))).toEqual({
      kind: 'lead',
      text: "You're in the lead by 230 points!",
      icon: 'crown',
      tone: 'good',
    });
    expect(text(leadMessage(view({ feedback: { rank: 1, nextUp: null, leadBy: 1 } })))).toBe("You're in the lead by 1 point!");
  });

  it('tied for first', () => {
    expect(text(leadMessage(view({ feedback: { rank: 1, nextUp: null, leadBy: null, playerCount: 4 } })))).toBe("You're tied for the lead!");
  });

  it('no lead line when alone, not first, or without points', () => {
    expect(leadMessage(view({ feedback: { rank: 1, nextUp: null, leadBy: null, playerCount: 1 } }))).toBeNull();
    expect(leadMessage(view({ feedback: { rank: 2 } }))).toBeNull();
    expect(leadMessage(view({ score: 0, feedback: { rank: 1, nextUp: null, leadBy: null } }))).toBeNull();
  });

  it('leaderboardFeedback: lead when first, chase otherwise', () => {
    const first = leaderboardFeedback(view({ feedback: { rank: 1, previousRank: 3, rankDelta: 2, nextUp: null, leadBy: 230 } }));
    expect(first.rank?.text).toBe('You climbed 2 places!');
    expect(first.standing?.text).toBe("You're in the lead by 230 points!");
    expect(first.encouragement).not.toBeNull();
    const chasing = leaderboardFeedback(view({ feedback: { rank: 2, nextUp: { rank: 1, nickname: 'Sam', pointsBehind: 90 } } }));
    expect(chasing.standing?.text).toBe('Only 90 points behind Sam in 1st!');
    expect(leaderboardFeedback(view({ feedback: null }))).toEqual({ rank: null, standing: null, encouragement: null });
  });
});

// ---------------------------------------------------------------------------
// Encouragement
// ---------------------------------------------------------------------------

describe('encouragement', () => {
  const bucket = (o: ViewOpts) => encouragementBucket(view(o));

  it('comeback: a big climb, or from the bottom half into the top half', () => {
    expect(bucket({ feedback: { rank: 2, previousRank: 5, rankDelta: 3 } })).toBe('comeback');
    expect(bucket({ feedback: { rank: 3, previousRank: 4, rankDelta: 1, playerCount: 6 } })).toBe('comeback');
    // Even on the final leaderboard.
    expect(bucket({ feedback: { rank: 1, previousRank: 4, rankDelta: 3, questionsLeft: 0, nextUp: null, leadBy: 10 } })).toBe('comeback');
  });

  it('gaining: climbed within the same half', () => {
    expect(bucket({ feedback: { rank: 2, previousRank: 3, rankDelta: 1, playerCount: 6 } })).toBe('gaining');
  });

  it('last question: final variants (first place gets its own)', () => {
    expect(bucket({ feedback: { rank: 1, previousRank: 1, rankDelta: 0, questionsLeft: 0, nextUp: null, leadBy: 300 } })).toBe('final_first');
    expect(bucket({ feedback: { rank: 3, previousRank: 3, rankDelta: 0, questionsLeft: 0 } })).toBe('final');
    expect(bucket({ score: 0, feedback: { rank: 1, previousRank: 1, rankDelta: 0, questionsLeft: 0, nextUp: null } })).toBe('final');
  });

  it('leading, first points, dropped, close, behind, holding', () => {
    expect(bucket({ feedback: { rank: 1, previousRank: 1, rankDelta: 0, nextUp: null, leadBy: 100 } })).toBe('leading');
    expect(bucket({ score: 0, feedback: { rank: 1, previousRank: 1, rankDelta: 0, nextUp: null } })).toBe('first_points');
    expect(bucket({ feedback: { rank: 3, previousRank: 2, rankDelta: -1 } })).toBe('dropped');
    expect(bucket({ feedback: { rank: 3, previousRank: 3, rankDelta: 0, nextUp: { rank: 2, nickname: 'Sam', pointsBehind: 300 } } })).toBe('close');
    expect(bucket({ feedback: { rank: 4, previousRank: 4, rankDelta: 0, nextUp: { rank: 3, nickname: 'Sam', pointsBehind: 2500 } } })).toBe('behind');
    expect(bucket({ feedback: { rank: null, previousRank: null, rankDelta: null, nextUp: null } })).toBe('holding');
    expect(encouragementBucket(view({ feedback: null }))).toBeNull();
  });

  it('the examples from the brief are among the wordings', () => {
    expect(ENCOURAGEMENTS.comeback).toContain('Amazing comeback!');
    expect(ENCOURAGEMENTS.gaining).toContain("You're catching up!");
    expect(ENCOURAGEMENTS.behind).toContain("Don't give up — the next question could change everything!");
  });

  it('the wording comes from the bucket and is deterministic (same session, question and player → same text)', () => {
    const o: ViewOpts = { feedback: { rank: 4, previousRank: 4, rankDelta: 0, nextUp: { rank: 3, nickname: 'Sam', pointsBehind: 2500 } } };
    const a = encouragementMessage(view(o));
    const b = encouragementMessage(view(o));
    expect(a).toEqual(b);
    expect(ENCOURAGEMENTS.behind as readonly string[]).toContain(a?.text);
    expect(a?.kind).toBe('encourage');
  });

  it('different players (or questions) can get different wordings, all from the same rules', () => {
    for (const name of Object.keys(ENCOURAGEMENTS) as EncouragementBucket[]) expect(ENCOURAGEMENTS[name].length).toBeGreaterThan(1);
    const o: ViewOpts = { feedback: { rank: 2, previousRank: 5, rankDelta: 3 } };
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) seen.add(encouragementMessage(view({ ...o, playerId: `p${i}` }))!.text);
    expect([...seen].sort()).toEqual([...ENCOURAGEMENTS.comeback].sort());
  });

  it('feedbackSeed / pickVariant are stable', () => {
    expect(feedbackSeed('s', 1, 'p')).toBe(feedbackSeed('s', 1, 'p'));
    expect(feedbackSeed('s', 1, 'p')).not.toBe(feedbackSeed('s', 2, 'p'));
    expect(feedbackSeed('s', 1, 'p')).not.toBe(feedbackSeed('s', 1, 'q'));
    expect(feedbackSeed('s', 1, 'p')).toBeGreaterThanOrEqual(0);
    expect(pickVariant(['a', 'b', 'c'], 4)).toBe('b');
  });
});

// ---------------------------------------------------------------------------
// FINISHED
// ---------------------------------------------------------------------------

describe('finishedMessage', () => {
  it(`best streak of ${BADGE_STREAK}+ wins the extra line`, () => {
    expect(finishedMessage(view({ phase: 'FINISHED', feedback: { bestStreak: 4, rank: 1 } }))).toEqual({
      kind: 'best_streak',
      text: 'Best streak: 4 correct answers in a row!',
      icon: 'flame',
      tone: 'flare',
    });
  });

  it('podium (2nd / 3rd), others, winners and 0 points', () => {
    expect(text(finishedMessage(view({ phase: 'FINISHED', feedback: { rank: 2, bestStreak: 2 } })))).toBe('A podium finish — brilliant!');
    expect(text(finishedMessage(view({ phase: 'FINISHED', feedback: { rank: 3 } })))).toBe('A podium finish — brilliant!');
    expect(text(finishedMessage(view({ phase: 'FINISHED', feedback: { rank: 5 } })))).toMatch(/thanks for playing|see you next game/);
    expect(finishedMessage(view({ phase: 'FINISHED', feedback: { rank: 1, nextUp: null, leadBy: 20 } }))).toBeNull();
    expect(finishedMessage(view({ phase: 'FINISHED', score: 0, feedback: { rank: 4 } }))).toBeNull();
    expect(finishedMessage(view({ phase: 'FINISHED', feedback: null }))).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Icons, not emoji
// ---------------------------------------------------------------------------

describe('message text', () => {
  it('never contains emoji (icons are SVG names)', () => {
    const all: (FeedbackMessage | null)[] = [
      streakMessage(facts({ streak: 6 }), 'correct'),
      streakMessage(facts({ streakLost: 3 }), 'partial'),
      rankChangeMessage(view({ feedback: { rank: 3, previousRank: 5, rankDelta: 2 } })),
      chaseMessage(view()),
      leadMessage(view({ feedback: { rank: 1, nextUp: null, leadBy: 5 } })),
      finishedMessage(view({ phase: 'FINISHED', feedback: { bestStreak: 3 } })),
    ];
    const texts = [...all.map((m) => m?.text ?? ''), ...Object.values(ENCOURAGEMENTS).flat()];
    for (const t of texts) expect(t).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});
