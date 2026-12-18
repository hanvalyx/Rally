/**
 * Theme-aware components: the same component renders Rally's original ("classic") look or the
 * Christmas look depending on useTheme().theme (lib/theme.tsx).
 *
 *  - Answer shapes: classic bolt/hexagon/star/moon/plus/drop vs festive star/tree/bell/snowflake/
 *    gift/bauble, through OptionShape, OPTION_STYLES[i].Icon (what AnswerTile & co. render) and
 *    the per-theme helpers; dimmed borders carry both themes' opacities keyed on <html data-theme>.
 *  - StageBackground: snow + lights only in Christmas (and still only when `decorations`).
 *  - JoinBanner / Podium: Santa, holly and the festive frame only in Christmas; classic is the
 *    original layout (a saved Santa-mode photo is ignored).
 *  - Logo (Quiz Buddy): Santa hat in Christmas, the "I know!" sparkle in classic.
 *  - HomePage: festive wreath + greeting vs the original tile grid and copy.
 *  - HostControlBar: the "Santa mode" button only in Christmas; the saved photo is left alone.
 *
 * Rendered with react-dom/server. Each test pins its theme through the real theme store
 * (setTestTheme: a game-theme override, as live game pages use), so nothing depends on today's
 * date or a saved preference.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { createMemoryRouter, RouterProvider } from 'react-router';
import type { HostView, LeaderboardEntry, PublicOption } from '../../shared/types.ts';
import { DEFAULT_CAST } from '../../shared/cast.ts';
import {
  AnswerTile,
  CHRISTMAS_OPTION_STYLES,
  CHRISTMAS_SHAPES,
  CLASSIC_OPTION_STYLES,
  CLASSIC_SHAPES,
  JoinBanner,
  OPTION_STYLES,
  OptionShape,
  optionStyle,
  optionStyleFor,
  Podium,
  shapeFor,
  ShapeBolt,
  ShapeClassicStar,
  ShapeDrop,
  ShapeHexagon,
  ShapeMoon,
  ShapePlus,
  ShapeStar,
  ShapeTree,
  StageBackground,
  useOptionStyles,
} from '../../client/src/game-ui/index.ts';
import { Logo, LogoMark } from '../../client/src/ui/Logo.tsx';
import { AuthProvider } from '../../client/src/lib/auth.tsx';
import { getThemeSnapshot, pushThemeOverride } from '../../client/src/lib/theme.tsx';
import HomePage from '../../client/src/pages/HomePage.tsx';
import { HostControlBar, hostPrimaryAction } from '../../client/src/pages/game/components/HostControlBar.tsx';
import { resetTestTheme, setTestTheme as setTheme } from './themeTestUtils.ts';

function render(node: ReactNode): string {
  const router = createMemoryRouter([{ path: '*', element: node }], { initialEntries: ['/'] });
  return renderToString(<RouterProvider router={router} />).replace(/<!-- -->/g, '');
}

const html = (node: ReactNode) => renderToString(node).replace(/<!-- -->/g, '');

// First path command of each shape (enough to tell the artwork apart).
const PATH = {
  bolt: 'd="M30 3 L9 27.5 H22 L17 45 L39.5 19.5 H26.5 L33.5 3 Z"',
  hexagon: 'd="M24 3.5 L41.8 13.75 V34.25 L24 44.5 L6.2 34.25 V13.75 Z"',
  classicStar: 'd="M24 4 L29.29 17.72 L43.97 18.51',
  moon: 'd="M25.43 4.06 A20 20 0 1 0 43.69 27.52 A15 15 0 1 1 25.43 4.06 Z"',
  plus: 'd="M18 4.5 H30 V18 H43.5 V30 H30 V43.5 H18 V30 H4.5 V18 H18 Z"',
  drop: 'd="M24 3.5 C24 3.5 9.5 20 9.5 30 A14.5 14.5 0 0 0 38.5 30 C38.5 20 24 3.5 24 3.5 Z"',
  festiveStar: 'd="M23 5.78Q24 3.5 25 5.78',
  tree: 'd="M24 3.5L36 16.5H28.5',
  bell: 'd="M14.81 10.52C8.27 12.9',
  snowflake: 'd="M21 24L21 5L27 5L27 24Z',
  gift: 'd="M24 17C19 17 12.8 17 12 13.4',
  bauble: 'd="M7.5 29.5A16.5 16.5 0 1 1 40.5 29.5',
} as const;
const CLASSIC_PATHS = [PATH.bolt, PATH.hexagon, PATH.classicStar, PATH.moon, PATH.plus, PATH.drop];
const CHRISTMAS_PATHS = [PATH.festiveStar, PATH.tree, PATH.bell, PATH.snowflake, PATH.gift, PATH.bauble];

const SANTA_HAT_RED = '#e0384a';
// Classic logo: the Quiz Buddy's "I know!" sparkle (Christmas swaps it for the Santa hat).
const LOGO_SPARK = 'd="M7 0.9C7.72 3.78 7.72 3.78 10.6 4.5C7.72 5.22 7.72 5.22 7 8.1C6.28 5.22 6.28 5.22 3.4 4.5C6.28 3.78 6.28 3.78 7 0.9Z"';
/** 1×1 PNG. */
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const santa = { dataUrl: PNG, adjust: { zoom: 1.2, offsetY: 5, glasses: false } };

const entry = (i: number, score: number, rank: number): LeaderboardEntry => ({
  playerId: `p${i}`,
  nickname: `Player ${i}`,
  score,
  rank,
  previousRank: rank,
  lastPoints: 0,
  streak: 0,
});
const entries = [entry(1, 900, 1), entry(2, 800, 2), entry(3, 700, 3)];
const option = (text: string): PublicOption => ({ id: `o-${text}`, text, imageUrl: null, imageAlt: '' });

beforeEach(() => setTheme('christmas'));
afterEach(() => resetTestTheme());

// ---------------------------------------------------------------------------
// The theme source: the real store, with a live game's theme on top
// ---------------------------------------------------------------------------

describe('theme source', () => {
  it("components follow the applied theme; a game's theme pushed on top wins until it is removed", () => {
    setTheme('christmas');
    expect(getThemeSnapshot().theme).toBe('christmas');
    expect(html(<OptionShape index={0} />)).toContain(PATH.festiveStar);

    const leaveGame = pushThemeOverride('classic'); // what useGameTheme('classic') does on a game page
    expect(getThemeSnapshot().theme).toBe('classic');
    expect(html(<OptionShape index={0} />)).toContain(PATH.bolt);
    expect(html(<StageBackground>x</StageBackground>)).not.toContain('festive-');
    expect(html(<LogoMark />)).toContain(LOGO_SPARK);

    leaveGame();
    expect(getThemeSnapshot().theme).toBe('christmas');
    expect(html(<OptionShape index={0} />)).toContain(PATH.festiveStar);
    expect(html(<StageBackground>x</StageBackground>)).toContain('data-festive-decorations');
  });
});

// ---------------------------------------------------------------------------
// Answer shapes
// ---------------------------------------------------------------------------

describe('answer shapes per theme', () => {
  it('the named shapes keep their own artwork (classic set restored; ShapeStar is the festive star)', () => {
    expect(html(<ShapeBolt />)).toContain(PATH.bolt);
    expect(html(<ShapeHexagon />)).toContain(PATH.hexagon);
    expect(html(<ShapeClassicStar />)).toContain(PATH.classicStar);
    expect(html(<ShapeMoon />)).toContain(PATH.moon);
    expect(html(<ShapePlus />)).toContain(PATH.plus);
    expect(html(<ShapeDrop />)).toContain(PATH.drop);
    expect(html(<ShapeStar />)).toContain(PATH.festiveStar);
    expect(html(<ShapeTree />)).toContain(PATH.tree);
    expect(CLASSIC_SHAPES).toHaveLength(6);
    expect(CHRISTMAS_SHAPES).toHaveLength(6);
    expect(new Set([...CLASSIC_SHAPES, ...CHRISTMAS_SHAPES]).size).toBe(12);
    // Decorative by default, labelled when given a title (same contract in both sets).
    expect(html(<ShapeBolt />)).toContain('aria-hidden="true"');
    expect(html(<ShapeStar title="Star" />)).toContain('role="img" aria-label="Star"');
  });

  it('OptionShape and OPTION_STYLES[i].Icon draw slot i in the current theme', () => {
    for (const [theme, paths] of [
      ['classic', CLASSIC_PATHS],
      ['christmas', CHRISTMAS_PATHS],
    ] as const) {
      setTheme(theme);
      for (let i = 0; i < 6; i++) {
        const Icon = OPTION_STYLES[i].Icon;
        expect(html(<OptionShape index={i} />)).toContain(paths[i]);
        expect(html(<Icon size={20} />)).toContain(paths[i]);
        expect(html(<Icon size={20} />)).toContain('width="20"');
        expect(optionStyle(i).Icon).toBe(Icon); // stable component per slot
      }
      expect(html(<OptionShape index={7} />)).toContain(paths[1]); // wraps like optionStyle()
    }
  });

  it('a forced theme wins over the current one; per-theme helpers are fixed', () => {
    setTheme('christmas');
    expect(html(<OptionShape index={0} theme="classic" />)).toContain(PATH.bolt);
    setTheme('classic');
    expect(html(<OptionShape index={0} theme="christmas" />)).toContain(PATH.festiveStar);
    expect(shapeFor('classic', 2)).toBe(ShapeClassicStar);
    expect(shapeFor('christmas', 0)).toBe(ShapeStar);
    expect(shapeFor('classic', -1)).toBe(ShapeDrop);

    expect(CLASSIC_OPTION_STYLES.map((s) => s.shapeName)).toEqual(['bolt', 'hexagon', 'star', 'moon', 'plus', 'drop']);
    expect(CLASSIC_OPTION_STYLES.map((s) => s.colorName)).toEqual(['Tangerine', 'Cobalt', 'Citron', 'Berry', 'Aqua', 'Lavender']);
    expect(CHRISTMAS_OPTION_STYLES.map((s) => s.shapeName)).toEqual(['star', 'tree', 'bell', 'snowflake', 'gift', 'bauble']);
    expect(CHRISTMAS_OPTION_STYLES.map((s) => s.colorName)).toEqual(['Holly red', 'Pine green', 'Butter gold', 'Icy blue', 'Candy pink', 'Plum']);
    expect(optionStyleFor('classic', 6).letter).toBe('A');
    expect(optionStyleFor('christmas', 3).Icon).toBe(CHRISTMAS_SHAPES[3]);

    function Probe() {
      return <p>{useOptionStyles().map((s) => s.shapeName).join(',')}</p>;
    }
    setTheme('classic');
    expect(html(<Probe />)).toContain('bolt,hexagon,star,moon,plus,drop');
    setTheme('christmas');
    expect(html(<Probe />)).toContain('star,tree,bell,snowflake,gift,bauble');
  });

  it('colour classes are the same token-based classes in both themes; dimmed borders follow <html data-theme>', () => {
    for (let i = 0; i < 6; i++) {
      for (const key of ['tile', 'bg', 'onText', 'text', 'border', 'ring', 'fill', 'stroke', 'cssVar', 'letter'] as const) {
        expect(CLASSIC_OPTION_STYLES[i][key]).toBe(CHRISTMAS_OPTION_STYLES[i][key]);
        expect(OPTION_STYLES[i][key]).toBe(CLASSIC_OPTION_STYLES[i][key]);
      }
      // The theme-following border = the classic opacity + the christmas one under [data-theme=christmas].
      const christmasDim = CHRISTMAS_OPTION_STYLES[i].borderDim;
      expect(OPTION_STYLES[i].borderDim).toBe(`${CLASSIC_OPTION_STYLES[i].borderDim} [[data-theme=christmas]_&]:${christmasDim}`);
    }
    // Classic keeps the original translucent borders.
    expect(CLASSIC_OPTION_STYLES.map((s) => s.borderDim)).toEqual([
      'border-opt-a/45',
      'border-opt-b/55',
      'border-opt-c/45',
      'border-opt-d/55',
      'border-opt-e/45',
      'border-opt-f/45',
    ]);
  });

  it('AnswerTile (projector) shows the theme shape next to the letter', () => {
    setTheme('classic');
    const classic = html(<AnswerTile option={option('Saturn')} index={0} />);
    expect(classic).toContain(PATH.bolt);
    expect(classic).not.toContain(PATH.festiveStar);
    expect(classic).toContain('Saturn');

    setTheme('christmas');
    const festive = html(<AnswerTile option={option('Saturn')} index={1} state="dimmed" />);
    expect(festive).toContain(PATH.tree);
    expect(festive).not.toContain(PATH.hexagon);
    expect(festive).toContain('[[data-theme=christmas]_&amp;]:border-opt-b/70');
  });
});

// ---------------------------------------------------------------------------
// StageBackground
// ---------------------------------------------------------------------------

describe('StageBackground decorations', () => {
  it('snow + lights only in Christmas, and only when decorations are on', () => {
    setTheme('christmas');
    const festive = html(<StageBackground>hi</StageBackground>);
    expect(festive).toContain('data-festive-decorations');
    expect(festive).toContain('festive-snow');
    expect(festive).toContain('festive-lights');
    expect(html(<StageBackground decorations={false}>hi</StageBackground>)).not.toContain('data-festive-decorations');

    setTheme('classic');
    const classic = html(<StageBackground>hi</StageBackground>);
    expect(classic).not.toContain('data-festive-decorations');
    expect(classic).not.toContain('festive-');
    expect(classic).toContain('stage stage-bg relative isolate text-stage-50');
    expect(html(<StageBackground decorations>hi</StageBackground>)).not.toContain('festive-');
  });
});

// ---------------------------------------------------------------------------
// JoinBanner / Podium
// ---------------------------------------------------------------------------

describe('JoinBanner per theme', () => {
  const banner = (santaPhoto?: typeof santa | null) =>
    html(
      <JoinBanner pin="482913" joinUrl="http://rally.test/join/482913" qrSrc="/api/sessions/s1/qr.svg" quizTitle="Quiz" playerCount={4} santaPhoto={santaPhoto} />,
    );

  it('classic: the original plain panel (no Santa, no frame, no holly), even with a Santa photo saved', () => {
    setTheme('classic');
    for (const out of [banner(), banner(santa)]) {
      expect(out).not.toContain('data-santa');
      expect(out).not.toContain(PNG);
      expect(out).not.toContain('festive-');
      expect(out).toContain('grid items-center gap-8 rounded-sheet bg-stage-800/85 p-6 ring-1 ring-white/10 sm:p-10 lg:grid-cols-[1fr_auto] lg:gap-14');
      expect(out).toContain('class="flex flex-wrap items-center gap-4"');
      expect(out).toContain('scoreboard text-pin text-flare');
      expect(out).toContain('rally.test/join');
      expect(out).toContain('4 players joined');
      expect(out).toContain('alt="QR code that opens rally.test/join with PIN 482913"');
    }
  });

  it('christmas: stitched frame, holly corners and Santa (cartoon or the host photo)', () => {
    setTheme('christmas');
    const plain = banner();
    expect(plain).toContain('festive-stitch');
    expect(plain).toContain('festive-holly');
    expect(plain).toContain('data-santa-face="cartoon"');
    expect(banner(santa)).toContain('data-santa-face="photo"');
  });

  it('the compact strip is identical in both themes', () => {
    const compact = () => html(<JoinBanner pin="482913" joinUrl="http://rally.test/join/482913" layout="compact" santaPhoto={santa} />);
    setTheme('classic');
    const a = compact();
    setTheme('christmas');
    expect(compact()).toBe(a);
    expect(a).not.toContain('data-santa');
  });
});

describe('Podium per theme', () => {
  it('classic: the original steps (no Santa, no holly, 1.25rem step corners); confetti uses classic shapes', () => {
    setTheme('classic');
    for (const out of [html(<Podium entries={entries} />), html(<Podium entries={entries} santaPhoto={santa} />)]) {
      expect(out).not.toContain('data-santa');
      expect(out).not.toContain('festive-');
      expect(out).not.toContain('container-type:size');
      expect(out).toContain('flex origin-bottom items-start justify-center rounded-t-[1.25rem] shadow-tile motion-safe:animate-rise');
      expect(out).toContain('Player 1');
      expect(out).toContain('1st place: Player 1, 900 points');
    }
  });

  it('christmas: Santa above the lowest step and holly on the winner', () => {
    setTheme('christmas');
    const out = html(<Podium entries={entries} />);
    expect(out).toContain('data-santa-expression="laugh"');
    expect(out).toContain('festive-holly');
    expect(out).toContain('relative flex origin-bottom items-start justify-center rounded-t-[1.5rem]');
    expect(html(<Podium entries={entries} santaPhoto={santa} />)).toContain('data-santa-face="photo"');
  });
});

// ---------------------------------------------------------------------------
// Logo
// ---------------------------------------------------------------------------

describe('Logo per theme', () => {
  it('classic: the "I know!" sparkle, no Santa hat; christmas: the Santa hat, no sparkle', () => {
    setTheme('classic');
    const classic = html(<LogoMark />);
    expect(classic).toContain(LOGO_SPARK);
    expect(classic).not.toContain(SANTA_HAT_RED);
    expect(render(<Logo to="/" />)).toContain(LOGO_SPARK);

    setTheme('christmas');
    const festive = html(<LogoMark />);
    expect(festive).toContain(SANTA_HAT_RED);
    expect(festive).not.toContain(LOGO_SPARK);
    expect(render(<Logo to="/" />)).toContain(SANTA_HAT_RED);

    // An explicit theme wins.
    expect(html(<LogoMark theme="classic" />)).toContain(LOGO_SPARK);
    setTheme('classic');
    expect(html(<LogoMark theme="christmas" />)).toContain(SANTA_HAT_RED);
  });
});

// ---------------------------------------------------------------------------
// HomePage
// ---------------------------------------------------------------------------

describe('HomePage per theme', () => {
  const home = () =>
    render(
      <AuthProvider>
        <HomePage />
      </AuthProvider>,
    );

  it('classic: the original hero (tilted tile grid, classic shapes, "Running the event?"), nothing festive', () => {
    setTheme('classic');
    const out = home();
    expect(out).toContain('Got a game PIN?');
    expect(out).toContain('Running the event?');
    expect(out).not.toContain('Merry Quizmas');
    expect(out).not.toContain('Ho-ho-hosting');
    expect(out).not.toContain('data-santa');
    expect(out).not.toContain('festive-');
    expect(out).toContain('mx-auto grid w-full max-w-sm grid-cols-3 gap-4 sm:max-w-md lg:max-w-none');
    expect(out).toContain('ring-1 ring-white/10');
    for (const p of CLASSIC_PATHS) expect(out).toContain(p);
    for (const p of CHRISTMAS_PATHS) expect(out).not.toContain(p);
    expect(out).toContain(LOGO_SPARK);
  });

  it('christmas: greeting, Santa in the wreath of festive tiles, holly, snow + lights', () => {
    setTheme('christmas');
    const out = home();
    expect(out).toContain('Got a game PIN?');
    expect(out).toContain('Merry Quizmas!');
    expect(out).toContain('Ho-ho-hosting a quiz?');
    expect(out).not.toContain('Running the event?');
    expect(out).toContain('data-santa-expression="wink"');
    expect(out).toContain('data-festive-decorations');
    expect(out).toContain('festive-holly');
    for (const p of CHRISTMAS_PATHS) expect(out).toContain(p);
    for (const p of CLASSIC_PATHS) expect(out).not.toContain(p);
    expect(out).toContain(SANTA_HAT_RED);
  });

  it('the PIN form is the same in both themes', () => {
    const form = (out: string) => out.slice(out.indexOf('<form'), out.indexOf('</form>'));
    setTheme('classic');
    const a = form(home());
    setTheme('christmas');
    expect(form(home())).toBe(a);
    expect(a).toContain('id="home-pin"');
  });
});

// ---------------------------------------------------------------------------
// HostControlBar
// ---------------------------------------------------------------------------

function hostView(extra: Partial<HostView> = {}): HostView {
  return {
    role: 'host',
    theme: 'classic',
    cast: [...DEFAULT_CAST],
    sessionId: 's1',
    pin: '482913',
    joinUrl: 'http://rally.test/join/482913',
    quizTitle: 'Quiz',
    phase: 'LOBBY',
    pausedFrom: null,
    questionIndex: -1,
    totalQuestions: 5,
    question: null,
    countdownEndsAt: null,
    deadline: null,
    pausedRemainingMs: null,
    answeredCount: 0,
    playerCount: 2,
    reveal: null,
    leaderboard: null,
    podium: null,
    joinLocked: false,
    roster: [],
    standings: null,
    ...extra,
  };
}

describe('HostControlBar per theme', () => {
  const bar = (collapsed = false) => {
    const view = hostView();
    const noop = () => {};
    return render(
      <HostControlBar
        view={view}
        status="online"
        primary={hostPrimaryAction(view)}
        pending={null}
        onAction={noop}
        onPrimary={noop}
        onRequestEndGame={noop}
        onRequestFinishEarly={noop}
        onToggleLock={noop}
        lockPending={false}
        onOpenRoster={noop}
        onCopyJoinLink={noop}
        collapsed={collapsed}
        onCollapsedChange={noop}
        fullscreen={{ supported: false, active: false, toggle: noop }}
      />,
    );
  };

  it('"Santa mode" is a Christmas-only control; the rest of the bar is unchanged', () => {
    setTheme('classic');
    const classic = bar();
    expect(classic).not.toContain('Santa mode');
    expect(classic).not.toMatch(/aria-haspopup="dialog"/);
    expect(classic).toContain('Projector view');
    expect(classic).toContain('Start game');
    expect(bar(true)).not.toContain('Santa');

    setTheme('christmas');
    expect(bar()).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*>.*Santa mode/);
  });
});

describe('Badge per theme', () => {
  it('an info badge on a stage keeps the original cobalt-blue tint in Classic and an icy tint in Christmas (CSS variant)', async () => {
    const { Badge } = await import('../../client/src/ui/Badge.tsx');
    const out = html(<Badge tone="info">Info</Badge>);
    // Classic (no christmas ancestor): HEAD's stage:bg-cobalt/25. Christmas: its cobalt is holly red, so an icy tint wins.
    expect(out).toContain('stage:bg-cobalt/25 christmas:stage:bg-opt-d/20');
    expect(out).toContain('bg-info-soft text-info');
  });
});
