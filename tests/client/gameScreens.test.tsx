/**
 * Live-game screens (react-dom/server render, no DOM):
 *  - GAME-6: nobody scored → no "You won!" on phones and a "no points" screen on the projector.
 *  - FE-2 / FE-5 / FE-7 / FE-10: projector and phone layout contracts (height caps, inline
 *    "Tied", stage-sized reveal text, full answer text on phones).
 *  - Enhancement 5: phone feedback after a question (partial credit, streaks, rank change,
 *    chase / lead, encouragement) and streak flames on the projector leaderboard.
 *  - Enhancement 3: the phone question image keeps its original markup with default settings.
 *
 * The theme is pinned (RALLY_TEST_THEME, default classic like the fixtures) so the results never
 * depend on today's date ('auto' follows the season). The contracts hold in both themes.
 */
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { createMemoryRouter, RouterProvider } from 'react-router';
import type { ReactNode } from 'react';
import { isThemeName } from '../../shared/theme.ts';
import type { DisplayView, LeaderboardEntry, PlayerFeedback, PlayerResult, PlayerView, PublicQuestion } from '../../shared/types.ts';
import { DEFAULT_CAST } from '../../shared/cast.ts';
import { AnswerTile, LeaderboardList } from '../../client/src/game-ui/index.ts';
import { optionLayout, QuestionStage } from '../../client/src/game-ui/QuestionStage.tsx';
import { setThemePreference } from '../../client/src/lib/theme.tsx';
import { AnswerScreen, FinishedScreen, LeaderboardScreen, RevealScreen } from '../../client/src/pages/game/components/PlayerScreens.tsx';
import { StageScreen } from '../../client/src/pages/game/components/StageScreen.tsx';

const THEME = isThemeName(process.env.RALLY_TEST_THEME) ? process.env.RALLY_TEST_THEME : 'classic';
setThemePreference(THEME);

function render(node: ReactNode): string {
  const router = createMemoryRouter([{ path: '*', element: node }], { initialEntries: ['/'] });
  return renderToString(<RouterProvider router={router} />).replace(/<!-- -->/g, '');
}

const entry = (i: number, score: number, rank: number): LeaderboardEntry => ({
  playerId: `p${i}`,
  nickname: `Player ${i}`,
  score,
  rank,
  previousRank: rank,
  lastPoints: 0,
  streak: 0,
});

function question(extra: Partial<PublicQuestion> = {}): PublicQuestion {
  return {
    id: 'q1',
    index: 0,
    total: 1,
    type: 'single',
    prompt: 'Which planet has the most moons?',
    imageUrl: null,
    imageAlt: '',
    durationSec: 20,
    points: 1000,
    scored: true,
    options: ['Saturn', 'Jupiter', 'Uranus', 'Neptune'].map((text, i) => ({ id: `o${i}`, text, imageUrl: null, imageAlt: '' })),
    imageDisplay: null,
    ...extra,
  };
}

function playerView(
  me: Partial<PlayerView['me']>,
  top: LeaderboardEntry[],
  phase: PlayerView['phase'] = 'FINISHED',
  extra: Partial<PlayerView> = {},
): PlayerView {
  return {
    role: 'player',
    theme: THEME,
    sessionId: 's1',
    quizTitle: 'Icebreaker',
    phase,
    pausedFrom: null,
    questionIndex: 0,
    totalQuestions: 1,
    question: null,
    countdownEndsAt: null,
    deadline: null,
    pausedRemainingMs: null,
    playerCount: top.length,
    me: { playerId: 'p1', nickname: 'Player 1', score: 0, rank: 1, previousRank: 1, ...me },
    myAnswer: null,
    result: null,
    leaderboardTop: top,
    feedback: null,
    ...extra,
  };
}

function displayView(extra: Partial<DisplayView>): DisplayView {
  return {
    role: 'display',
    theme: THEME,
    cast: [...DEFAULT_CAST],
    sessionId: 's1',
    pin: '123456',
    joinUrl: 'http://rally.test/join/123456',
    quizTitle: 'Icebreaker',
    phase: 'FINISHED',
    pausedFrom: null,
    questionIndex: 0,
    totalQuestions: 1,
    question: null,
    countdownEndsAt: null,
    deadline: null,
    pausedRemainingMs: null,
    answeredCount: 0,
    playerCount: 3,
    reveal: null,
    leaderboard: null,
    podium: null,
    joinLocked: false,
    ...extra,
  };
}

describe('GAME-6: nobody scored', () => {
  const allZero = [entry(1, 0, 1), entry(2, 0, 1), entry(3, 0, 1)];

  it('phone: rank 1 with 0 points is not a win', () => {
    const html = render(<FinishedScreen view={playerView({ score: 0, rank: 1 }, allZero)} />);
    expect(html).not.toContain('You won!');
    expect(html).not.toContain('You finished');
    expect(html).toContain('No winners this time');
    expect(html).not.toContain('aria-label="Final podium"');
  });

  it('phone: a player who scored and ranks 1st still wins', () => {
    const html = render(<FinishedScreen view={playerView({ score: 1800, rank: 1 }, [entry(1, 1800, 1), entry(2, 0, 2)])} />);
    expect(html).toContain('You won!');
    expect(html).toContain('aria-label="Final podium"');
    // The 0-point player is not on the podium.
    expect(html).not.toContain('Player 2');
  });

  it('phone: 0 points while others scored → no placement, no "won"', () => {
    const html = render(<FinishedScreen view={playerView({ playerId: 'p2', score: 0, rank: 2 }, [entry(1, 900, 1), entry(2, 0, 2)])} />);
    expect(html).not.toContain('You won!');
    expect(html).toContain('No points this time');
  });

  it('phone leaderboard: 0 points is not "You\'re 1st"', () => {
    const html = render(<LeaderboardScreen view={playerView({ score: 0, rank: 1 }, allZero, 'LEADERBOARD')} />);
    expect(html).not.toContain('1st');
  });

  it('projector: empty podium → "No points scored" with the final standings', () => {
    const html = render(<StageScreen view={displayView({ podium: [], leaderboard: allZero })} clockOffsetMs={0} />);
    expect(html).toContain('No points scored — thanks for playing!');
    expect(html).not.toContain('Final podium');
    expect(html).toContain('aria-label="Final standings"');
    expect(html).toContain('Player 3');
  });

  it('projector: zero-score entries are never shown on the podium', () => {
    const html = render(<StageScreen view={displayView({ podium: [entry(1, 500, 1), entry(2, 0, 2)], leaderboard: [] })} clockOffsetMs={0} />);
    expect(html).toContain('Final podium');
    expect(html).toContain('Player 1');
    expect(html).not.toContain('Player 2');
  });
});

describe('projector layout (FE-2 / FE-5 / FE-7)', () => {
  it('3–4 picture answers share one row at xl and every image has a height cap', () => {
    const four = optionLayout(4, true);
    expect(four.cols).toContain('xl:grid-cols-4');
    expect(four.image).toMatch(/max-h-\[clamp\([^)]*vh/);
    expect(optionLayout(3, true).cols).toContain('lg:grid-cols-3');
    expect(optionLayout(6, true).image).toMatch(/max-h-/);
  });

  it('every option layout is a single column at phone width (no unprefixed multi-column grid)', () => {
    for (const images of [true, false]) {
      for (let n = 1; n <= 6; n++) {
        const classes = optionLayout(n, images).cols.split(/\s+/);
        expect(classes).toContain('grid-cols-1');
        // Multi-column classes only from a breakpoint up (sm: ≥ 640px), never at the base width.
        expect(classes.filter((c) => /^grid-cols-(?!1$)/.test(c))).toEqual([]);
      }
    }
  });

  it('3 picture answers render as one column on a phone and 3 across from lg', () => {
    const q = question({
      options: ['The tidy one', 'Three monitors', 'Standing desk'].map((text, i) => ({ id: `o${i}`, text, imageUrl: `/media/k${i}.png`, imageAlt: `desk ${i}` })),
    });
    const html = render(<QuestionStage question={q} />);
    const ul = html.match(/<ul aria-label="Answer options" class="([^"]*)"/);
    expect(ul).not.toBeNull();
    const classes = ul![1].split(/\s+/);
    expect(classes).toContain('grid-cols-1');
    expect(classes).toContain('lg:grid-cols-3');
    expect(classes).not.toContain('grid-cols-3');
  });

  it('a stage AnswerTile image is height-capped and fully visible (object-contain)', () => {
    const html = render(<AnswerTile option={{ id: 'o1', text: 'Rex', imageUrl: '/media/x.png', imageAlt: 'A dog' }} index={0} />);
    expect(html).toMatch(/<img[^>]*class="[^"]*max-h-\[clamp\(/);
    expect(html).toContain('object-contain');
  });

  it('stage leaderboard rows set their own line-height, scale with vh, and show "Tied" inline', () => {
    const html = render(<LeaderboardList entries={[entry(1, 10, 1), entry(2, 10, 1)]} size="stage" />);
    expect(html).toContain('leading-tight');
    expect(html).toMatch(/min-h-\[clamp\([^)]*vh/);
    expect(html).toContain('Tied');
    expect(html).not.toMatch(/flex-col[^"]*"><span class="scoreboard/);
  });

  it('reveal shows the correct answer at stage size and the bar labels at ≥ 24px-class sizes', () => {
    const q = question();
    const view = displayView({
      phase: 'REVEAL',
      question: q,
      reveal: { correctOptionIds: ['o0'], explanation: '', counts: { o0: 2, o1: 1 }, answeredCount: 3, correctCount: 2, partialCount: 0 },
    });
    const html = render(<StageScreen view={view} clockOffsetMs={0} />);
    const correctList = html.slice(html.indexOf('aria-label="Correct answer"'));
    expect(correctList).toContain('text-stage-option');
    expect(html).toContain('text-[clamp(1.1rem,0.6rem+0.9vw,1.75rem)]');
    expect(html).not.toMatch(/line-clamp-2[^"]*text-base/);
  });
});

describe('phone answer screen (FE-10)', () => {
  const longOption = 'The treaty signed in 1648 that ended the Thirty Years War in the Holy Roman Empire, known as the Westphalia one';

  it('shows the whole answer text (no 3-line clamp) in rows that grow to fit', () => {
    const q = question({ options: [0, 1, 2, 3].map((i) => ({ id: `o${i}`, text: `${longOption} ${i}`, imageUrl: null, imageAlt: '' })) });
    const html = render(
      <AnswerScreen question={q} deadline={null} clockOffsetMs={0} selection={[]} onSelect={() => undefined} onSubmitMulti={() => undefined} disabled={false} />,
    );
    expect(html).toContain(`${longOption} 3`);
    expect(html).not.toContain('line-clamp-3');
    expect(html).toContain('auto-rows-[minmax(min-content,1fr)]');
    // Long answers step down a size so they fit the button.
    expect(html).toContain('text-[0.8125rem]');
  });

  it('the question image keeps its original markup with default settings (enhancement 3)', () => {
    const answer = (q: PublicQuestion) =>
      render(<AnswerScreen question={q} deadline={null} clockOffsetMs={0} selection={[]} onSelect={() => undefined} onSubmitMulti={() => undefined} disabled={false} />);
    const html = answer(question({ imageUrl: '/media/abc.png', imageAlt: 'A cat' }));
    expect(html).toContain('<img src="/media/abc.png" alt="A cat" class="max-h-28 self-center rounded-xl object-contain"/>');
    // Hidden on phones by the author → no picture at all.
    const hidden = answer(
      question({
        imageUrl: '/media/abc.png',
        imageAlt: 'A cat',
        imageDisplay: {
          stage: { fit: 'contain', zoom: 1, x: 50, y: 50, size: 'medium' },
          phone: { fit: 'contain', zoom: 1, x: 50, y: 50, size: 'small', show: false },
        },
      }),
    );
    expect(hidden).not.toContain('<img');
  });
});

// ---------------------------------------------------------------------------
// Enhancement 5: phone feedback + projector streak flames
// ---------------------------------------------------------------------------

function facts(over: Partial<PlayerFeedback> = {}): PlayerFeedback {
  return {
    streak: 0,
    bestStreak: 0,
    streakLost: 0,
    rank: 2,
    previousRank: 4,
    rankDelta: 2,
    nextUp: { rank: 1, nickname: 'Sam', pointsBehind: 120 },
    leadBy: null,
    playerCount: 5,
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
    pointsAwarded: 850,
    correctOptionIds: ['o0'],
    explanation: '',
    ...over,
  };
}

const multi = question({ type: 'multi', index: 1, total: 5 });
const EMOJI = /\p{Extended_Pictographic}/u;

describe('phone feedback after a question', () => {
  const reveal = (r: Partial<PlayerResult>, fb: Partial<PlayerFeedback> | null, myAnswer: string[] = ['o0']) =>
    render(
      <RevealScreen
        view={playerView({ score: 2400, rank: 2, previousRank: 4 }, [], 'REVEAL', {
          question: multi,
          questionIndex: 1,
          totalQuestions: 5,
          result: result(r),
          myAnswer: { optionIds: myAnswer, responseMs: 3000 },
          feedback: fb ? facts(fb) : null,
        })}
      />,
    );

  it('REVEAL partial credit: "Partly right!", correct picks, wrong picks, points, the correct answers', () => {
    const html = reveal(
      { correct: false, outcome: 'partial', accuracy: 0.5, correctSelected: 2, correctTotal: 3, wrongSelected: 1, pointsAwarded: 300, correctOptionIds: ['o0', 'o1', 'o2'] },
      { streak: 0, streakLost: 0 },
      ['o0', 'o1', 'o3'],
    );
    expect(html).toContain('Partly right!');
    expect(html).toContain('2 of 3 correct · 1 wrong pick');
    expect(html).toContain('+300');
    expect(html).toContain('bg-flare text-ink'); // its own look (not the red "Not quite")
    expect(html).not.toContain('Not quite');
    expect(html).toContain('Correct answers');
  });

  it('REVEAL streak: flame line (SVG, no emoji) with a polite live region', () => {
    const html = reveal({}, { streak: 3 });
    expect(html).toContain('Correct!');
    expect(html).toContain('3 correct answers in a row!');
    expect(html).toContain('data-feedback="streak"');
    expect(html).toMatch(/data-feedback="streak"[\s\S]*?<svg/);
    expect(html).toContain('aria-live="polite"');
    expect(html).not.toMatch(EMOJI);
    expect(reveal({}, { streak: 6 })).toContain("You&#x27;re on fire! 6-answer streak!");
  });

  it('REVEAL: partial credit ends a streak (and says why); rank / chase lines wait for the leaderboard', () => {
    const html = reveal({ correct: false, outcome: 'partial', accuracy: 0.5, correctSelected: 1, correctTotal: 2, pointsAwarded: 200 }, { streakLost: 4 });
    expect(html).toContain('Your 4-answer streak ended — only fully correct answers keep it going.');
    expect(html).not.toContain('climbed');
    expect(html).not.toContain('behind');
  });

  it('REVEAL without feedback facts (older server) renders as before, no feedback list', () => {
    const html = reveal({}, null);
    expect(html).toContain('Correct!');
    expect(html).not.toContain('data-feedback');
  });

  it('LEADERBOARD: rank change (SVG arrow), chase and an encouraging line', () => {
    const top = [entry(9, 2520, 1), entry(1, 2400, 2), entry(3, 1200, 3)];
    top[0].nickname = 'Sam';
    const html = render(
      <LeaderboardScreen
        view={playerView({ score: 2400, rank: 2, previousRank: 4 }, top, 'LEADERBOARD', {
          question: multi,
          questionIndex: 1,
          totalQuestions: 5,
          result: result(),
          feedback: facts(),
        })}
      />,
    );
    expect(html).toContain("You&#x27;re 2nd");
    expect(html).toContain('You climbed 2 places!');
    expect(html).toContain('Only 120 points behind Sam in 1st!');
    expect(html).toContain('data-feedback="encourage"');
    expect(html).toContain('aria-live="polite"');
    expect(html).not.toContain('▲');
    expect(html).not.toMatch(EMOJI);
  });

  it('LEADERBOARD in first place: the lead; dropped / holding lines', () => {
    const lead = render(
      <LeaderboardScreen
        view={playerView({ score: 3000, rank: 1, previousRank: 1 }, [entry(1, 3000, 1), entry(2, 2770, 2)], 'LEADERBOARD', {
          feedback: facts({ rank: 1, previousRank: 1, rankDelta: 0, nextUp: null, leadBy: 230 }),
        })}
      />,
    );
    expect(lead).toContain('Holding strong at 1st place!');
    expect(lead).toContain('You&#x27;re in the lead by 230 points!');

    const dropped = render(
      <LeaderboardScreen
        view={playerView({ score: 900, rank: 3, previousRank: 2 }, [], 'LEADERBOARD', {
          feedback: facts({ rank: 3, previousRank: 2, rankDelta: -1, nextUp: { rank: 2, nickname: 'Ana', pointsBehind: 2000 } }),
        })}
      />,
    );
    expect(dropped).toContain('You dropped 1 place.');
    expect(dropped).toContain('2,000 points behind Ana in 2nd.');
  });

  it('LEADERBOARD without feedback facts keeps the plain movement pill', () => {
    const html = render(<LeaderboardScreen view={playerView({ score: 900, rank: 2, previousRank: 3 }, [entry(1, 900, 2)], 'LEADERBOARD')} />);
    expect(html).toContain('Up 1 place');
    expect(html).not.toContain('data-feedback="encourage"');
  });

  it('FINISHED keeps the placement and adds one line', () => {
    const html = render(
      <FinishedScreen
        view={playerView({ score: 1800, rank: 2 }, [entry(2, 2000, 1), entry(1, 1800, 2)], 'FINISHED', { feedback: facts({ rank: 2, bestStreak: 4 }) })}
      />,
    );
    expect(html).toContain('You finished');
    expect(html).toContain('2nd');
    expect(html).toContain('Best streak: 4 correct answers in a row!');
    expect(html.match(/data-feedback=/g)?.length).toBe(1);
  });

  it('looks the same (theme tokens only) in the Classic and Christmas themes', () => {
    const view = playerView({ score: 2400, rank: 2, previousRank: 4 }, [], 'LEADERBOARD', { feedback: facts() });
    const out: Record<string, string> = {};
    try {
      for (const theme of ['classic', 'christmas'] as const) {
        setThemePreference(theme);
        out[theme] = render(<LeaderboardScreen view={{ ...view, theme }} />);
      }
    } finally {
      setThemePreference(THEME);
    }
    expect(out.christmas).toContain('You climbed 2 places!');
    expect(out.christmas).toBe(out.classic);
  });
});

describe('projector leaderboard streak flames', () => {
  const withStreak = (streak: number) => ({ ...entry(1, 900, 1), streak });

  it('a flame badge with the count for 3+ in a row, read as "3 in a row"', () => {
    const html = render(<LeaderboardList entries={[withStreak(3), entry(2, 800, 2)]} size="stage" limit={10} />);
    expect(html).toContain(', 3 in a row');
    expect(html).toMatch(/<span class="truncate font-semibold">Player 1<\/span><span class="inline-flex shrink-0[^"]*"><svg/);
    expect(html.match(/in a row/g)?.length).toBe(1);
    expect(html).not.toMatch(EMOJI);
  });

  it('the badge lives in the nickname cell, so rows (and the top-10 fit) are unchanged without one', () => {
    const plain = render(<LeaderboardList entries={[entry(1, 900, 1), entry(2, 800, 2)]} size="stage" animate={false} />);
    const two = render(<LeaderboardList entries={[withStreak(2), entry(2, 800, 2)]} size="stage" animate={false} />);
    expect(two).toBe(plain);
    const three = render(<LeaderboardList entries={[withStreak(3), entry(2, 800, 2)]} size="stage" animate={false} />);
    // Same row classes (height / padding / font) with the badge.
    const rowClasses = (html: string) => html.match(/<li class="[^"]*"/g);
    expect(rowClasses(three)).toEqual(rowClasses(plain));
    expect(three).toContain('text-[0.62em]');
  });

  it('phone and host lists stay as they were unless asked', () => {
    expect(render(<LeaderboardList entries={[withStreak(5)]} size="phone" />)).not.toContain('in a row');
    expect(render(<LeaderboardList entries={[withStreak(5)]} size="compact" />)).not.toContain('in a row');
    expect(render(<LeaderboardList entries={[withStreak(5)]} size="phone" showStreak />)).toContain(', 5 in a row');
  });

  it('the stage LEADERBOARD screen shows them', () => {
    const html = render(<StageScreen view={displayView({ phase: 'LEADERBOARD', leaderboard: [withStreak(4), entry(2, 800, 2)] })} clockOffsetMs={0} />);
    expect(html).toContain(', 4 in a row');
  });

  it('the projector reveal counts partial credit', () => {
    const view = displayView({
      phase: 'REVEAL',
      question: question({ type: 'multi' }),
      reveal: { correctOptionIds: ['o0', 'o1'], explanation: '', counts: { o0: 2, o1: 1 }, answeredCount: 3, correctCount: 1, partialCount: 2 },
    });
    expect(render(<StageScreen view={view} clockOffsetMs={0} />)).toContain('2 partly right');
  });
});
