/**
 * The 3-2-1 countdown with the upcoming question's image (enhancement 2):
 *  - without an image the splash is byte-for-byte what it was before (stage + phone);
 *  - with one, the picture sits next to the digits (side by side from lg on the projector,
 *    stacked on phones), the digits keep their full size, and no answer options are shown;
 *  - phones follow the question's phone view (hidden there → the original splash);
 *  - the picture is preloaded so the question screen has it cached.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { act, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { DEFAULT_IMAGE_DISPLAY, type ImageDisplay } from '../../shared/imageDisplay.ts';
import type { DisplayView, PlayerFeedback, PlayerView, PublicQuestion } from '../../shared/types.ts';
import { DEFAULT_CAST } from '../../shared/cast.ts';
import { CountdownSplash } from '../../client/src/game-ui/index.ts';
import { setThemePreference } from '../../client/src/lib/theme.tsx';
import { CountdownScreen } from '../../client/src/pages/game/components/PlayerScreens.tsx';
import { StageScreen } from '../../client/src/pages/game/components/StageScreen.tsx';
import { installFakeDom } from './fakeDom.ts';

setThemePreference('classic');

function render(node: ReactNode): string {
  const router = createMemoryRouter([{ path: '*', element: node }], { initialEntries: ['/'] });
  return renderToString(<RouterProvider router={router} />).replace(/<!-- -->/g, '');
}

const IMG = '/media/fox-picture-key-0123456789.png';
const STAGE_DIAL = 'h-[clamp(9rem,6rem+12vw,20rem)] w-[clamp(9rem,6rem+12vw,20rem)]';
const STAGE_DIGITS = 'text-[clamp(5rem,3rem+8vw,13rem)]';
const OPTION_TEXTS = ['Red fox', 'Arctic fox', 'Fennec', 'Grey wolf'];

function question(extra: Partial<PublicQuestion> = {}): PublicQuestion {
  return {
    id: 'q2',
    index: 1,
    total: 5,
    type: 'single',
    prompt: 'Which animal is this?',
    imageUrl: IMG,
    imageAlt: 'A small orange animal in the snow',
    durationSec: 20,
    points: 1000,
    scored: true,
    // Never sent during COUNTDOWN; present here to prove the screen would not show them anyway.
    options: OPTION_TEXTS.map((text, i) => ({ id: `o${i}`, text, imageUrl: null, imageAlt: '' })),
    imageDisplay: null,
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// No image: exactly as before
// ---------------------------------------------------------------------------

/** renderToString output of CountdownSplash before enhancement 2 (baseline 5dbde5b). */
const BEFORE = {
  stagePaused:
    '<section aria-label="Question 2 of 5, starting soon" class="flex flex-col items-center justify-center text-center gap-8 px-8 py-12 flex-1"><p class="type-display font-bold text-flare text-[clamp(1.75rem,1rem+1.6vw,3rem)]">Question <!-- -->2<!-- --> of <!-- -->5</p><h2 class="max-w-[24ch] font-bold text-white text-stage-prompt">Which planet?</h2><p class="font-semibold text-stage-200 text-2xl">Pick every correct answer</p><div aria-hidden="true" class="relative grid place-items-center h-[clamp(9rem,6rem+12vw,20rem)] w-[clamp(9rem,6rem+12vw,20rem)]"><span class="absolute inset-0 rounded-full border-[6px] border-stage-600"></span><span class="scoreboard leading-none text-white motion-safe:animate-tick text-[clamp(5rem,3rem+8vw,13rem)]">||</span></div><p class="text-lg font-semibold text-stage-200">Paused by the host</p><span role="status" class="sr-only"></span></section>',
  stageGo:
    '<section aria-label="Question 2 of 5, starting soon" class="flex flex-col items-center justify-center text-center gap-8 px-8 py-12 flex-1"><p class="type-display font-bold text-flare text-[clamp(1.75rem,1rem+1.6vw,3rem)]">Question <!-- -->2<!-- --> of <!-- -->5</p><h2 class="max-w-[24ch] font-bold text-white text-stage-prompt">Which planet?</h2><p class="font-semibold text-stage-200 text-2xl">Pick one answer</p><div aria-hidden="true" class="relative grid place-items-center h-[clamp(9rem,6rem+12vw,20rem)] w-[clamp(9rem,6rem+12vw,20rem)]"><span class="absolute inset-0 rounded-full border-[6px] border-stage-600"></span><span class="scoreboard leading-none text-white motion-safe:animate-tick text-[clamp(5rem,3rem+8vw,13rem)]">Go</span></div><span role="status" class="sr-only"></span></section>',
  phonePaused:
    '<section aria-label="Question 2 of 5, starting soon" class="flex flex-col items-center justify-center text-center gap-5 px-5 py-8 flex-1"><p class="type-display font-bold text-flare text-2xl">Question <!-- -->2<!-- --> of <!-- -->5</p><h2 class="max-w-[24ch] font-bold text-white text-[1.625rem] leading-tight">Which planet?</h2><p class="font-semibold text-stage-200 text-base">Pick every correct answer</p><div aria-hidden="true" class="relative grid place-items-center h-32 w-32"><span class="absolute inset-0 rounded-full border-[6px] border-stage-600"></span><span class="scoreboard leading-none text-white motion-safe:animate-tick text-7xl">||</span></div><p class="text-lg font-semibold text-stage-200">Paused by the host</p><span role="status" class="sr-only"></span></section>',
  phoneGo:
    '<section aria-label="Question 2 of 5, starting soon" class="flex flex-col items-center justify-center text-center gap-5 px-5 py-8 flex-1"><p class="type-display font-bold text-flare text-2xl">Question <!-- -->2<!-- --> of <!-- -->5</p><h2 class="max-w-[24ch] font-bold text-white text-[1.625rem] leading-tight">Which planet?</h2><p class="font-semibold text-stage-200 text-base">Pick one answer</p><div aria-hidden="true" class="relative grid place-items-center h-32 w-32"><span class="absolute inset-0 rounded-full border-[6px] border-stage-600"></span><span class="scoreboard leading-none text-white motion-safe:animate-tick text-7xl">Go</span></div><span role="status" class="sr-only"></span></section>',
};

describe('countdown without an image', () => {
  const splash = (size: 'stage' | 'phone', paused: boolean, image: { imageUrl?: string | null; imageDisplay?: ImageDisplay | null } = {}) =>
    renderToString(
      <CountdownSplash
        size={size}
        questionNumber={2}
        totalQuestions={5}
        prompt="Which planet?"
        type={paused ? 'multi' : 'single'}
        endsAt={null}
        pausedRemainingMs={paused ? 2500 : null}
        className="flex-1"
        {...image}
      />,
    );

  it('renders byte-for-byte as before on the projector and on phones', () => {
    expect(splash('stage', true)).toBe(BEFORE.stagePaused);
    expect(splash('stage', false)).toBe(BEFORE.stageGo);
    expect(splash('phone', true)).toBe(BEFORE.phonePaused);
    expect(splash('phone', false)).toBe(BEFORE.phoneGo);
  });

  it('a null image (old questions) changes nothing', () => {
    expect(splash('stage', false, { imageUrl: null, imageDisplay: null })).toBe(BEFORE.stageGo);
    expect(splash('phone', true, { imageUrl: null, imageDisplay: DEFAULT_IMAGE_DISPLAY })).toBe(BEFORE.phonePaused);
  });

  it('a picture hidden on phones gives phones the original splash (the projector still shows it)', () => {
    const hidden: ImageDisplay = { ...DEFAULT_IMAGE_DISPLAY, phone: { ...DEFAULT_IMAGE_DISPLAY.phone, show: false } };
    expect(splash('phone', false, { imageUrl: IMG, imageDisplay: hidden })).toBe(BEFORE.phoneGo);
    expect(splash('stage', false, { imageUrl: IMG, imageDisplay: hidden })).toContain(`src="${IMG}"`);
  });
});

// ---------------------------------------------------------------------------
// With an image
// ---------------------------------------------------------------------------

describe('countdown with an image', () => {
  const q = question();

  it('projector: the picture next to the full-size digits (side by side from lg), no options', () => {
    const html = render(
      <CountdownSplash
        questionNumber={2}
        totalQuestions={5}
        prompt={q.prompt}
        type={q.type}
        imageUrl={q.imageUrl}
        imageAlt={q.imageAlt}
        imageDisplay={q.imageDisplay}
        endsAt={Date.now() + 2500}
      />,
    );
    expect(html).toContain('data-countdown-image');
    expect(html).toContain(`<img src="${IMG}" alt="A small orange animal in the snow"`);
    // Countdown context: the 3-2-1 screen's own height clamp.
    expect(html).toContain('max-h-[clamp(10rem,38vh,30rem)]');
    // The digits keep their size and still count.
    expect(html).toContain(STAGE_DIAL);
    expect(html).toContain(STAGE_DIGITS);
    expect(html).toMatch(/motion-safe:animate-tick[^"]*">3<\/span>/);
    expect(html).toContain('lg:flex-row');
    // From lg: picture first (left), then the digits (right).
    expect(html.indexOf('<img')).toBeLessThan(html.indexOf(STAGE_DIAL));
    // Stacked (below lg: portrait tablet, narrow window): the digits move above the picture so a tall
    // picture or the host's presenter bar can't push them below the fold.
    expect(html).toMatch(new RegExp(`class="relative grid place-items-center ${STAGE_DIAL.replace(/[[\]()+]/g, '\\$&')} shrink-0 max-lg:order-first"`));
    expect(html).toContain('Which animal is this?');
    for (const t of OPTION_TEXTS) expect(html).not.toContain(t);
  });

  it('phone: stacked, the digits keep their phone size, the picture uses the phone view', () => {
    const html = render(
      <CountdownSplash
        size="phone"
        questionNumber={2}
        totalQuestions={5}
        prompt={q.prompt}
        imageUrl={q.imageUrl}
        imageAlt={q.imageAlt}
        imageDisplay={null}
        endsAt={null}
        pausedRemainingMs={1200}
      />,
    );
    expect(html).toMatch(new RegExp(`<img src="${IMG}"[^>]*class="max-h-28 self-center rounded-xl object-contain`));
    expect(html).toContain('relative grid place-items-center h-32 w-32');
    expect(html).toContain('text-7xl');
    expect(html).not.toContain('lg:flex-row');
    // Phones: the digits always come above the picture (a large picture plus a long prompt must never
    // push them off a 641–720px-tall screen, and nobody scrolls during the countdown).
    expect(html).toContain('class="relative grid place-items-center h-32 w-32 shrink-0 order-first"');
    expect(html).not.toContain('max-height:40rem');
    expect(html).toContain('Paused by the host');
  });

  it('uses the question\'s framing (zoomed / filled frames)', () => {
    const framed: ImageDisplay = {
      stage: { fit: 'cover', zoom: 1.5, x: 30, y: 60, size: 'large' },
      phone: { fit: 'cover', zoom: 2, x: 10, y: 20, size: 'medium', show: true },
    };
    const stage = render(<CountdownSplash questionNumber={1} totalQuestions={1} imageUrl={IMG} imageAlt="fox" imageDisplay={framed} endsAt={null} />);
    expect(stage).toContain('data-image-frame="stage"');
    expect(stage).toContain('object-fit:cover');
    const phone = render(<CountdownSplash size="phone" questionNumber={1} totalQuestions={1} imageUrl={IMG} imageAlt="fox" imageDisplay={framed} endsAt={null} />);
    expect(phone).toContain('data-image-frame="phone"');
    expect(phone).toContain('scale(2)');
  });
});

// ---------------------------------------------------------------------------
// Live screens
// ---------------------------------------------------------------------------

function displayView(extra: Partial<DisplayView>): DisplayView {
  return {
    role: 'display',
    theme: 'classic',
    cast: [...DEFAULT_CAST],
    sessionId: 's1',
    pin: '123456',
    joinUrl: 'http://rally.test/join/123456',
    quizTitle: 'Animals',
    phase: 'COUNTDOWN',
    pausedFrom: null,
    questionIndex: 1,
    totalQuestions: 5,
    question: question(),
    countdownEndsAt: Date.now() + 3000,
    deadline: null,
    pausedRemainingMs: null,
    answeredCount: 0,
    playerCount: 4,
    reveal: null,
    leaderboard: null,
    podium: null,
    joinLocked: false,
    ...extra,
  };
}

const FEEDBACK: PlayerFeedback = {
  streak: 4,
  bestStreak: 4,
  streakLost: 0,
  rank: 2,
  previousRank: 4,
  rankDelta: 2,
  nextUp: { rank: 1, nickname: 'Sam', pointsBehind: 120 },
  leadBy: null,
  playerCount: 4,
  questionsLeft: 3,
};

function playerView(extra: Partial<PlayerView>): PlayerView {
  return {
    role: 'player',
    theme: 'classic',
    sessionId: 's1',
    quizTitle: 'Animals',
    phase: 'COUNTDOWN',
    pausedFrom: null,
    questionIndex: 1,
    totalQuestions: 5,
    question: question(),
    countdownEndsAt: Date.now() + 3000,
    deadline: null,
    pausedRemainingMs: null,
    playerCount: 4,
    me: { playerId: 'p1', nickname: 'Pat', score: 1800, rank: 2, previousRank: 4 },
    myAnswer: null,
    result: null,
    leaderboardTop: null,
    // Stale facts from the previous question must not leak onto the countdown.
    feedback: FEEDBACK,
    ...extra,
  };
}

describe('live countdown screens', () => {
  it('projector COUNTDOWN shows the image with the 3-2-1 and never the options', () => {
    const html = render(<StageScreen view={displayView({})} clockOffsetMs={0} />);
    expect(html).toContain(`src="${IMG}"`);
    expect(html).toContain(STAGE_DIAL);
    expect(html).not.toContain('aria-label="Answer options"');
    for (const t of OPTION_TEXTS) expect(html).not.toContain(t);
  });

  it('projector COUNTDOWN without an image keeps the original splash (no picture)', () => {
    const html = render(<StageScreen view={displayView({ question: question({ imageUrl: null }) })} clockOffsetMs={0} />);
    expect(html).not.toContain('<img');
    expect(html).not.toContain('data-countdown-image');
    expect(html).toContain(STAGE_DIAL);
  });

  it('paused during the countdown: the image stays, the digits show the pause', () => {
    const html = render(<StageScreen view={displayView({ phase: 'PAUSED', pausedFrom: 'COUNTDOWN', pausedRemainingMs: 2000 })} clockOffsetMs={0} />);
    expect(html).toContain(`src="${IMG}"`);
    expect(html).toContain('Paused by the host');
  });

  it('phone COUNTDOWN shows the image and the digits, no options and no feedback', () => {
    const html = render(<CountdownScreen view={playerView({})} clockOffsetMs={0} />);
    expect(html).toContain(`src="${IMG}"`);
    expect(html).toContain('h-32 w-32');
    for (const t of OPTION_TEXTS) expect(html).not.toContain(t);
    expect(html).not.toContain('in a row');
    expect(html).not.toContain('behind');
    expect(html).not.toContain('climbed');
  });

  it('phone COUNTDOWN without an image is the original splash', () => {
    const html = render(<CountdownScreen view={playerView({ question: question({ imageUrl: null }) })} clockOffsetMs={0} />);
    expect(html).not.toContain('<img');
    expect(html).toContain('h-32 w-32');
  });
});

// ---------------------------------------------------------------------------
// Preloading
// ---------------------------------------------------------------------------

describe('preloading', () => {
  const g = globalThis as Record<string, unknown>;
  afterEach(() => {
    delete g.Image;
  });

  it('starts loading the picture during the countdown (cached for the question screen)', async () => {
    const requested: string[] = [];
    g.Image = class {
      decoding = 'auto';
      set src(value: string) {
        requested.push(value);
      }
    };
    const dom = installFakeDom();
    try {
      const { createRoot } = await import('react-dom/client');
      const root = createRoot(dom.container as unknown as Element);
      const hidden: ImageDisplay = { ...DEFAULT_IMAGE_DISPLAY, phone: { ...DEFAULT_IMAGE_DISPLAY.phone, show: false } };
      const splash = (props: { size: 'stage' | 'phone'; imageUrl: string | null; imageDisplay?: ImageDisplay | null }) => (
        <CountdownSplash questionNumber={1} totalQuestions={3} endsAt={null} pausedRemainingMs={3000} imageAlt="fox" {...props} />
      );

      act(() => root.render(splash({ size: 'stage', imageUrl: null })));
      expect(requested).toEqual([]);

      act(() => root.render(splash({ size: 'stage', imageUrl: IMG })));
      expect(requested).toEqual([IMG]);

      // Phones whose view hides the picture don't download it.
      act(() => root.render(splash({ size: 'phone', imageUrl: '/media/other.png', imageDisplay: hidden })));
      expect(requested).toEqual([IMG]);

      act(() => root.render(splash({ size: 'phone', imageUrl: '/media/other.png' })));
      expect(requested).toEqual([IMG, '/media/other.png']);
      act(() => root.unmount());
    } finally {
      dom.uninstall();
    }
  });
});
