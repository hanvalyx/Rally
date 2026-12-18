/**
 * Christmas cast on the join screen and in the lobby (react-dom/server render, plus the fake DOM
 * for the lobby band's motion):
 *  - Join screen (Christmas): the duo stands around the PIN form (default cartoon cast before the
 *    PIN is known) and the nickname form (the host's cast from JoinLookup.cast); a row of presents
 *    below. Decorations are aria-hidden, ignore pointer events, never wrap a form control, and drop
 *    out on short screens. Classic: no cast at all, original markup.
 *  - Host lobby (StageScreen LOBBY, host + display): the sleigh band (view.cast) sits in its own row
 *    above the join banner; PIN, QR code, address and roster are all still rendered, outside the
 *    decorative band; the banner leaves out its own Santa while the band is shown. Classic: no band.
 *  - Phone lobby ("You're in!"): the duo replaces the check mark in Christmas only.
 *  - Reduced motion: the sleigh stands still (no Web Animations started).
 *
 * ChristmasCast itself (game-ui/cast) is replaced by a probe that prints the props it was given, so
 * these tests pin the integration (which scene, which slot, which cast), not the artwork. The last
 * block switches to the real component to check the art fits these layouts and stays decorative.
 * The screens load the artwork on demand (LazyChristmasCast): nothing is drawn before the chunk has
 * arrived (checked once below), then it renders synchronously, so it is loaded up front here.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { DEFAULT_CAST, type CastMemberView } from '../../shared/cast.ts';
import type { DisplayView, HostView, PlayerView } from '../../shared/types.ts';
import { resetTestTheme, setTestTheme } from './themeTestUtils.ts';
import { installFakeDom } from './fakeDom.ts';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** `real: true` → the mocked module renders the real ChristmasCast (last describe block). */
const castMode = vi.hoisted(() => ({ real: false }));

vi.mock('../../client/src/game-ui/cast/ChristmasCast.tsx', async (importOriginal) => {
  const { createElement } = await import('react');
  const actual = await importOriginal<typeof import('../../client/src/game-ui/cast/ChristmasCast.tsx')>();
  type Props = Parameters<typeof actual.ChristmasCast>[0];
  const Probe = (props: Props) =>
    createElement('i', {
      'data-probe': 'cast',
      'data-probe-scene': props.scene,
      'data-probe-only': props.only ?? 'both',
      'data-probe-heads': props.cast.map((m) => `${m.slot}:${m.headUrl ?? 'cartoon'}`).join(','),
      'data-probe-paused': String(!!props.paused),
      className: props.className,
    });
  return { ...actual, ChristmasCast: (props: Props) => createElement(castMode.real ? actual.ChristmasCast : Probe, props) };
});

const { JoinCastStage, NicknameForm, PinEntryForm } = await import('../../client/src/pages/game/components/JoinForms.tsx');
const { LobbyScreen } = await import('../../client/src/pages/game/components/PlayerScreens.tsx');
const { StageScreen } = await import('../../client/src/pages/game/components/StageScreen.tsx');
const { JoinBanner } = await import('../../client/src/game-ui/index.ts');
const JoinPage = (await import('../../client/src/pages/game/JoinPage.tsx')).default;
const { CAST_MOTION_MS, loadChristmasCast, useCastMotionWindow } = await import('../../client/src/game-ui/cast/LazyChristmasCast.tsx');
/** The join stage rendered before the artwork chunk has loaded (asserted in 'lazy artwork' below). */
const beforeChunk = renderToString(<JoinCastStage cast={[...DEFAULT_CAST]}>{<p data-form="" />}</JoinCastStage>);
await loadChristmasCast();

function render(node: ReactNode, path = '/'): string {
  const router = createMemoryRouter([{ path: '*', element: node }], { initialEntries: [path] });
  return renderToString(<RouterProvider router={router} />).replace(/<!-- -->/g, '');
}

function renderJoinRoute(path: string): string {
  const router = createMemoryRouter([{ path: '/join/:pin?', element: <JoinPage /> }], { initialEntries: [path] });
  return renderToString(<RouterProvider router={router} />).replace(/<!-- -->/g, '');
}

const HOST_CAST: CastMemberView[] = [
  { slot: 1, name: 'Sam', costume: 'santa', headUrl: '/media/cast/u1/head-1.png' },
  { slot: 2, name: 'Ivy', costume: 'elf', headUrl: '/media/cast/u1/head-2.png' },
];
const HOST_HEADS = '1:/media/cast/u1/head-1.png,2:/media/cast/u1/head-2.png';
const DEFAULT_HEADS = '1:cartoon,2:cartoon';

/** Probe elements in render order: { scene, only, heads }. */
function probes(html: string): Array<{ scene: string; only: string; heads: string }> {
  return [...html.matchAll(/<i data-probe="cast" data-probe-scene="([^"]*)" data-probe-only="([^"]*)" data-probe-heads="([^"]*)"/g)].map((m) => ({
    scene: m[1],
    only: m[2],
    heads: m[3],
  }));
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

/** Every aria-hidden="true" element's outer HTML (by tag matching on the server-rendered string). */
function hiddenRegions(html: string): string[] {
  const out: string[] = [];
  const stack: Array<{ tag: string; start: number; hidden: boolean }> = [];
  for (const m of html.matchAll(/<(\/?)([a-zA-Z][\w:-]*)([^>]*?)(\/?)>/g)) {
    const [whole, closing, rawTag, attrs, selfClosing] = m;
    const tag = rawTag.toLowerCase();
    const at = m.index ?? 0;
    if (closing) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tag !== tag) continue;
        const [open] = stack.splice(i);
        if (open.hidden) out.push(html.slice(open.start, at + whole.length));
        break;
      }
      continue;
    }
    if (selfClosing || VOID.has(tag)) continue;
    stack.push({ tag, start: at, hidden: /\saria-hidden="true"/.test(attrs) });
  }
  return out;
}

/** Opening tags of the elements carrying `attr` (e.g. data-cast-strip). */
function tagsWith(html: string, attr: string): string[] {
  return [...html.matchAll(new RegExp(`<[a-z]+[^>]*\\s${attr}(?:="[^"]*")?[^>]*>`, 'g'))].map((m) => m[0]);
}

function expectDecorative(html: string, attrs: string[]): void {
  for (const attr of attrs) {
    const tags = tagsWith(html, attr);
    expect(tags.length, attr).toBeGreaterThan(0);
    for (const tag of tags) {
      expect(tag, attr).toContain('aria-hidden="true"');
      expect(tag, attr).toContain('pointer-events-none');
    }
  }
  // Nothing interactive or meaningful ever sits inside a decorative (aria-hidden) region.
  for (const region of hiddenRegions(html)) {
    expect(region).not.toMatch(/<(form|input|button|label|a|h1|h2|p)\b/);
  }
}

function hostView(extra: Partial<HostView> = {}): HostView {
  return {
    role: 'host',
    theme: 'christmas',
    cast: HOST_CAST,
    sessionId: 's1',
    pin: '482913',
    joinUrl: 'http://rally.test/join/482913',
    quizTitle: 'Xmas quiz',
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

function displayView(extra: Partial<DisplayView> = {}): DisplayView {
  const { roster: _r, standings: _s, role: _role, ...rest } = hostView();
  return { ...rest, role: 'display', ...extra };
}

function playerView(extra: Partial<PlayerView> = {}): PlayerView {
  return {
    role: 'player',
    theme: 'christmas',
    sessionId: 's1',
    quizTitle: 'Xmas quiz',
    phase: 'LOBBY',
    pausedFrom: null,
    questionIndex: -1,
    totalQuestions: 5,
    question: null,
    countdownEndsAt: null,
    deadline: null,
    pausedRemainingMs: null,
    playerCount: 3,
    me: { playerId: 'p1', nickname: 'Rudy', score: 0, rank: null, previousRank: null },
    myAnswer: null,
    result: null,
    leaderboardTop: [],
    feedback: null,
    ...extra,
  };
}

const ROSTER = <section data-test-roster="">Players: Rudy, Holly</section>;

afterEach(() => resetTestTheme());

// ---------------------------------------------------------------------------
// Join screen
// ---------------------------------------------------------------------------

describe('join screen (Christmas)', () => {
  beforeEach(() => setTestTheme('christmas'));

  it('/join (no PIN yet): the default cartoon duo around the PIN form, presents below', () => {
    const html = renderJoinRoute('/join');
    expect(html).toContain('data-cast-layout="join"');
    const p = probes(html);
    // Pair above the form (phones, tablets) + one character each side (≥ 1024px), all with the default cast.
    expect(p).toEqual([
      { scene: 'duo', only: 'both', heads: DEFAULT_HEADS },
      { scene: 'duo', only: '1', heads: DEFAULT_HEADS },
      { scene: 'duo', only: '2', heads: DEFAULT_HEADS },
    ]);
    expect(html).toContain('data-cast-gifts=""');
    // The form is all there: PIN input (numeric keypad) and the Continue button.
    expect(html).toContain('id="join-pin"');
    expect(html).toContain('inputMode="numeric"');
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>.*Continue/);
    // Wider main so the characters can stand beside the 28rem form column.
    expect(html).toContain('id="main" class="mx-auto flex w-full max-w-5xl flex-1 flex-col"');
    expect(html).toContain('lg:grid-cols-[minmax(0,1fr)_minmax(0,28rem)_minmax(0,1fr)]');
    // Below lg the form keeps its 28rem column, centred under the pair.
    expect(html).toContain('mx-auto flex w-full min-w-0 max-w-md flex-1 flex-col lg:max-w-none');
  });

  it('decorations are aria-hidden, click-through, never wrap the form, and drop out on short screens', () => {
    const html = renderJoinRoute('/join');
    expectDecorative(html, ['data-cast-strip', 'data-cast-side', 'data-cast-gifts']);
    for (const attr of ['data-cast-strip', 'data-cast-side', 'data-cast-gifts']) {
      for (const tag of tagsWith(html, attr)) expect(tag).toContain('[@media(max-height:600px)]:hidden');
    }
    // Phones / tablets: the pair's row is sized from the free height (the form keeps its 33rem), so a
    // 640px-tall screen keeps the whole form; up to 15rem on phones, 20rem on tablets.
    expect(tagsWith(html, 'data-cast-strip')[0]).toContain('h-[clamp(5.5rem,100dvh_-_33rem,15rem)]');
    expect(tagsWith(html, 'data-cast-strip')[0]).toContain('md:h-[clamp(5.5rem,100dvh_-_33rem,20rem)]');
    expect(tagsWith(html, 'data-cast-strip')[0]).toContain('lg:hidden');
    // Side columns only from 1024px (narrower columns would shrink the characters to nothing).
    for (const tag of tagsWith(html, 'data-cast-side')) expect(tag).toMatch(/\bhidden\b.*lg:flex/);
    // Layout order: pair row, then the form, then the presents (no overlap by construction).
    const form = html.indexOf('<form');
    expect(html.indexOf('data-cast-strip')).toBeLessThan(form);
    expect(html.indexOf('data-cast-gifts')).toBeGreaterThan(html.indexOf('</form>'));
  });

  it('nickname step: the host cast from the PIN lookup stands around the form', () => {
    const html = render(
      <JoinCastStage cast={HOST_CAST}>
        <NicknameForm pin="482913" quizTitle="Xmas quiz" submitting={false} connecting={false} onSubmit={() => {}} />
      </JoinCastStage>,
    );
    expect(probes(html)).toEqual([
      { scene: 'duo', only: 'both', heads: HOST_HEADS },
      { scene: 'duo', only: '1', heads: HOST_HEADS },
      { scene: 'duo', only: '2', heads: HOST_HEADS },
    ]);
    expect(html).toContain('Your nickname');
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>.*Join game/);
    expectDecorative(html, ['data-cast-strip', 'data-cast-side', 'data-cast-gifts']);
  });

  it('JoinPage wiring: default cast before the lookup, JoinLookup.cast after, Christmas only', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../../client/src/pages/game/JoinPage.tsx', import.meta.url), 'utf8');
    expect(src).toContain('<JoinCastStage cast={DEFAULT_CAST}>{form}</JoinCastStage>');
    expect(src).toContain('if (festive) content = <JoinCastStage cast={castOf(stage.lookup) ?? DEFAULT_CAST}>{content}</JoinCastStage>;');
    expect(src).toContain("const castScene = useTheme().theme === 'christmas';");
    expect(src).toContain("const festive = theme === 'christmas';");
    // Players' phone pages never touch the host's local Santa-mode photo.
    expect(src).not.toMatch(/santa/i);
  });

  it('while the PIN is being looked up there are no characters yet (no default → host face swap)', () => {
    // /join/:pin starts in the lookup stage (effects don't run on the server).
    const html = renderJoinRoute('/join/482913');
    expect(html).toContain('Finding your game');
    expect(probes(html)).toEqual([]);
    expect(html).not.toContain('data-cast-layout');
  });
});

describe('join screen (Classic)', () => {
  beforeEach(() => setTestTheme('classic'));

  it('no cast, no presents, the original layout', () => {
    const html = renderJoinRoute('/join');
    expect(probes(html)).toEqual([]);
    expect(html).not.toContain('data-cast-');
    expect(html).toContain('id="main" class="mx-auto flex w-full max-w-md flex-1 flex-col"><form');
    expect(html).toContain('id="join-pin"');
  });

  it('the PIN form markup is identical in both themes (decorations live outside it)', () => {
    const form = (out: string) => out.slice(out.indexOf('<form'), out.indexOf('</form>'));
    const classic = form(render(<PinEntryForm onSubmit={() => {}} />));
    setTestTheme('christmas');
    expect(form(renderJoinRoute('/join'))).toBe(classic);
  });
});

// ---------------------------------------------------------------------------
// Host lobby (projector)
// ---------------------------------------------------------------------------

describe('host lobby (Christmas)', () => {
  beforeEach(() => setTestTheme('christmas'));

  it('host: the sleigh band with view.cast above the banner; PIN, QR, address and roster still rendered', () => {
    const html = render(<StageScreen view={hostView()} clockOffsetMs={0} lobbyExtra={ROSTER} />);
    expect(probes(html)).toEqual([{ scene: 'sleigh', only: 'both', heads: HOST_HEADS }]);
    const band = html.indexOf('data-cast-band="lobby"');
    const banner = html.indexOf('aria-label="How to join"');
    expect(band).toBeGreaterThan(-1);
    expect(band).toBeLessThan(banner);
    expect(html).toContain('482 913');
    expect(html).toContain('Game PIN 4 8 2 9 1 3');
    expect(html).toContain('src="/api/sessions/s1/qr.svg"');
    expect(html).toContain('rally.test/join');
    expect(html).toContain('data-test-roster=""');
    expectDecorative(html, ['data-cast-band']);
    // The band is its own row, sized to the viewport height so 720p / 768p keep the PIN on screen, and
    // taller on tall (1080p) screens so the faces read from the back of the room.
    expect(tagsWith(html, 'data-cast-band')[0]).toContain('h-[clamp(5rem,18vh,12rem)]');
    expect(tagsWith(html, 'data-cast-band')[0]).toContain('[@media(min-height:900px)]:h-[clamp(12rem,24vh,15rem)]');
    expect(tagsWith(html, 'data-cast-band')[0]).toContain('overflow-hidden');
    expect(tagsWith(html, 'data-cast-band')[0]).not.toMatch(/\b(absolute|fixed)\b/);
  });

  it("the banner leaves out its own Santa while the band is shown (holly, frame, PIN keep)", () => {
    const html = render(<StageScreen view={hostView()} clockOffsetMs={0} lobbyExtra={ROSTER} />);
    expect(html).not.toContain('data-santa-avatar');
    expect(html).toContain('festive-stitch');
    expect(html).toContain('festive-holly');
    expect(html).toContain('scoreboard text-pin text-flare');
  });

  it('display (/display): same band, fed by the display view', () => {
    const html = render(<StageScreen view={displayView({ cast: [...DEFAULT_CAST] })} clockOffsetMs={0} lobbyExtra={<p>Waiting…</p>} />);
    expect(probes(html)).toEqual([{ scene: 'sleigh', only: 'both', heads: DEFAULT_HEADS }]);
  });

  it('a new session_state view with an edited cast updates the riders', () => {
    const edited: CastMemberView[] = [HOST_CAST[0], { ...HOST_CAST[1], headUrl: '/media/cast/u1/head-2b.png' }];
    const html = render(<StageScreen view={hostView({ cast: edited })} clockOffsetMs={0} />);
    expect(probes(html)[0].heads).toBe('1:/media/cast/u1/head-1.png,2:/media/cast/u1/head-2b.png');
  });

  it('a view without a cast falls back to the default duo', () => {
    const html = render(<StageScreen view={hostView({ cast: [] })} clockOffsetMs={0} />);
    expect(probes(html)).toEqual([{ scene: 'sleigh', only: 'both', heads: DEFAULT_HEADS }]);
  });

  it('only the lobby has the band', () => {
    const html = render(<StageScreen view={hostView({ phase: 'LEADERBOARD', leaderboard: [] })} clockOffsetMs={0} />);
    expect(html).not.toContain('data-cast-band');
    expect(probes(html)).toEqual([]);
  });

  it('without motion (server render / reduced motion) the sleigh is parked in the middle of the band', () => {
    const html = render(<StageScreen view={hostView()} clockOffsetMs={0} />);
    expect(html).toMatch(/class="absolute inset-0" style="transform:translateX\(50%\)"><div class="absolute bottom-0 left-0 top-\[7%\] flex" style="transform:translateX\(-50%\)"><i data-probe="cast" data-probe-scene="sleigh"/);
  });
});

describe('lazy artwork and motion window', () => {
  it('nothing is drawn before the artwork chunk has loaded; the layout boxes are already in place', () => {
    expect(beforeChunk).toContain('data-cast-strip=""');
    expect(beforeChunk).toContain('data-cast-side="1"');
    expect(beforeChunk).toContain('data-form=""');
    expect(probes(beforeChunk)).toEqual([]);
  });

  it('the game screens import only the lazy wrapper, never the artwork module itself', () => {
    for (const file of ['pages/game/components/JoinForms.tsx', 'pages/game/components/PlayerScreens.tsx', 'pages/game/components/StageScreen.tsx']) {
      const src = readFileSync(fileURLToPath(new URL(`../../client/src/${file}`, import.meta.url)), 'utf8');
      expect(src, file).toContain("game-ui/cast/LazyChristmasCast.tsx'");
      expect(src, file).not.toMatch(/from '[^']*game-ui\/cast\/ChristmasCast\.tsx'/);
    }
  });

  it('join screen and phone lobby: the characters move at first, then settle into their still pose', async () => {
    vi.useFakeTimers();
    const dom = installFakeDom();
    try {
      setTestTheme('christmas');
      const { createRoot } = await import('react-dom/client');
      type Node = { tagName?: string; firstChild: Node | null; nextSibling: Node | null; getAttribute?: (n: string) => string | null };
      const paused = () => {
        const out: Array<string | null> = [];
        const walk = (n: Node | null) => {
          for (let c = n?.firstChild ?? null; c; c = c.nextSibling) {
            if (c.tagName === 'I' && c.getAttribute?.('data-probe') === 'cast') out.push(c.getAttribute('data-probe-paused'));
            walk(c);
          }
        };
        walk(dom.container as unknown as Node);
        return out;
      };
      const root = createRoot(dom.container as unknown as Element);
      await act(async () => root.render(<JoinCastStage cast={[...DEFAULT_CAST]}>{null}</JoinCastStage>));
      expect(paused()).toEqual(['false', 'false', 'false']);
      await act(async () => vi.advanceTimersByTime(CAST_MOTION_MS + 10));
      expect(paused()).toEqual(['true', 'true', 'true']);
      // The host's faces arriving (PIN looked up) start another window.
      await act(async () => root.render(<JoinCastStage cast={HOST_CAST}>{null}</JoinCastStage>));
      expect(paused()).toEqual(['false', 'false', 'false']);
      await act(async () => vi.advanceTimersByTime(CAST_MOTION_MS + 10));
      expect(paused()).toEqual(['true', 'true', 'true']);
      await act(async () => root.render(<LobbyScreen view={playerView()} cast={HOST_CAST} />));
      expect(paused()).toEqual(['false']);
      await act(async () => vi.advanceTimersByTime(CAST_MOTION_MS + 10));
      expect(paused()).toEqual(['true']);
      await act(async () => root.unmount());
    } finally {
      dom.uninstall();
      vi.useRealTimers();
    }
  });

  it('useCastMotionWindow is exported for other cast screens', () => {
    expect(typeof useCastMotionWindow).toBe('function');
    expect(CAST_MOTION_MS).toBeGreaterThanOrEqual(10_000);
  });
});

describe('host lobby (Classic)', () => {
  beforeEach(() => setTestTheme('classic'));

  it('no band and no cast; PIN, QR and roster unchanged', () => {
    const html = render(<StageScreen view={hostView({ theme: 'classic' })} clockOffsetMs={0} lobbyExtra={ROSTER} />);
    expect(html).not.toContain('data-cast-band');
    expect(probes(html)).toEqual([]);
    expect(html).toContain('<div class="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-8"><section aria-label="How to join"');
    expect(html).toContain('482 913');
    expect(html).toContain('src="/api/sessions/s1/qr.svg"');
    expect(html).toContain('data-test-roster=""');
  });
});

describe('JoinBanner mascot switch', () => {
  it('Christmas: Santa by default, none with mascot={false}; classic never', () => {
    const banner = (mascot?: boolean) =>
      renderToString(<JoinBanner pin="482913" joinUrl="http://rally.test/join/482913" qrSrc="/q.svg" playerCount={3} mascot={mascot} />);
    setTestTheme('christmas');
    expect(banner()).toContain('data-santa-avatar');
    const plain = banner(false);
    expect(plain).not.toContain('data-santa-avatar');
    expect(plain).toContain('festive-holly');
    expect(plain).toContain('3 players');
    setTestTheme('classic');
    expect(banner(false)).toBe(banner(true));
  });
});

// ---------------------------------------------------------------------------
// Phone lobby
// ---------------------------------------------------------------------------

describe("phone lobby ('You're in!')", () => {
  it('Christmas: the waving duo instead of the check mark', () => {
    setTestTheme('christmas');
    const html = render(<LobbyScreen view={playerView()} cast={HOST_CAST} />);
    expect(probes(html)).toEqual([{ scene: 'duo', only: 'both', heads: HOST_HEADS }]);
    expect(html).toContain('You&#x27;re in!');
    expect(html).toContain('Rudy');
    expect(html).not.toContain('rounded-full motion-safe:animate-pop-in bg-good-bright');
    expectDecorative(html, ['data-cast-layout']);
  });

  it('Classic (or no cast): the original check mark screen', () => {
    setTestTheme('classic');
    const classic = render(<LobbyScreen view={playerView({ theme: 'classic' })} cast={HOST_CAST} />);
    expect(probes(classic)).toEqual([]);
    expect(classic).toBe(render(<LobbyScreen view={playerView({ theme: 'classic' })} />));
    setTestTheme('christmas');
    expect(probes(render(<LobbyScreen view={playerView()} />))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Lobby band motion (fake DOM)
// ---------------------------------------------------------------------------

describe('lobby band motion', () => {
  type Call = { keyframes: Keyframe[]; options: KeyframeAnimationOptions; cancelled: boolean };
  type Dom = ReturnType<typeof installFakeDom>;
  let dom: Dom;
  let createRoot: (typeof import('react-dom/client'))['createRoot'];

  beforeAll(async () => {
    dom = installFakeDom();
    ({ createRoot } = await import('react-dom/client'));
  });
  afterAll(() => dom.uninstall());
  beforeEach(() => setTestTheme('christmas'));

  async function mountLobby(reduce: boolean): Promise<{ calls: Call[]; unmount: () => void }> {
    const calls: Call[] = [];
    const doc = dom.document as unknown as { createElement: (tag: string) => Record<string, unknown> };
    const create = doc.createElement;
    doc.createElement = (tag: string) => {
      const el = create.call(doc, tag);
      el.animate = (keyframes: Keyframe[], options: KeyframeAnimationOptions) => {
        const call: Call = { keyframes, options, cancelled: false };
        calls.push(call);
        return { cancel: () => void (call.cancelled = true) };
      };
      return el;
    };
    (dom.window as unknown as Record<string, unknown>).matchMedia = (query: string) => ({
      matches: reduce && query.includes('reduce'),
      addEventListener() {},
      removeEventListener() {},
    });
    const root = createRoot(dom.container as unknown as Element);
    await act(async () => root.render(<StageScreen view={hostView()} clockOffsetMs={0} />));
    return {
      calls,
      unmount: () => {
        act(() => root.unmount());
        doc.createElement = create;
      },
    };
  }

  it('glides: two nested layers share one progress curve (band 0 → 100%, sleigh −100% → 0), looping', async () => {
    const { calls, unmount } = await mountLobby(false);
    try {
      expect(calls).toHaveLength(2);
      const [outer, sleigh] = calls;
      expect(outer.options.iterations).toBe(Infinity);
      expect(sleigh.options.duration).toBe(outer.options.duration);
      expect(outer.keyframes[0].transform).toBe('translateX(0%)');
      expect(outer.keyframes.at(-1)?.transform).toBe('translateX(100%)');
      expect(sleigh.keyframes[0].transform).toBe('translateX(-100%)');
      expect(sleigh.keyframes.at(-1)?.transform).toBe('translateX(0%)');
      expect(outer.keyframes.map((k) => k.offset)).toEqual(sleigh.keyframes.map((k) => k.offset));
      // Only transforms are animated (compositor-friendly).
      for (const k of [...outer.keyframes, ...sleigh.keyframes]) expect(Object.keys(k).sort()).toEqual(expect.arrayContaining(['offset', 'transform']));
      for (const k of [...outer.keyframes, ...sleigh.keyframes]) for (const key of Object.keys(k)) expect(['offset', 'transform', 'easing']).toContain(key);
    } finally {
      unmount();
    }
    expect(calls.every((c) => c.cancelled)).toBe(true);
  });

  it('reduced motion: no animation, the sleigh stays parked', async () => {
    const { calls, unmount } = await mountLobby(true);
    try {
      expect(calls).toHaveLength(0);
    } finally {
      unmount();
    }
  });
});

// ---------------------------------------------------------------------------
// With the real ChristmasCast artwork
// ---------------------------------------------------------------------------

describe('real cast artwork in these layouts', () => {
  beforeEach(() => {
    castMode.real = true;
    setTestTheme('christmas');
  });
  afterEach(() => {
    castMode.real = false;
  });

  /** Opening tags of the cast's root SVGs. */
  const castSvgs = (html: string) => [...html.matchAll(/<svg[^>]*data-cast-scene="(?:duo|sleigh)"[^>]*>/g)].map((m) => m[0]);

  it('join screen: three decorative SVGs (pair + one per side), sized by height, cartoon faces before the PIN is known', () => {
    const html = renderJoinRoute('/join');
    const svgs = castSvgs(html);
    expect(svgs).toHaveLength(3);
    for (const svg of svgs) {
      expect(svg).toContain('aria-hidden="true"');
      expect(svg).toMatch(/viewBox="0 0 \d+ \d+"/);
      expect(svg).toContain('w-auto max-w-full');
    }
    expect(svgs[0]).toContain('h-full');
    expect(svgs[1]).toContain('h-[clamp(10rem,32vh,18rem)]');
    expect(html).not.toMatch(/<image[^>]*href="\/media\//);
    expectDecorative(html, ['data-cast-strip', 'data-cast-side', 'data-cast-gifts']);
  });

  it("nickname step: the host's head images are drawn", () => {
    const html = render(
      <JoinCastStage cast={HOST_CAST}>
        <NicknameForm pin="482913" quizTitle="Xmas quiz" submitting={false} connecting={false} onSubmit={() => {}} />
      </JoinCastStage>,
    );
    expect(html).toContain('href="/media/cast/u1/head-1.png"');
    expect(html).toContain('href="/media/cast/u1/head-2.png"');
    expectDecorative(html, ['data-cast-strip', 'data-cast-side', 'data-cast-gifts']);
  });

  it('lobby: the sleigh SVG fills the band height, carries both host faces, stays inside the band', () => {
    const html = render(<StageScreen view={hostView()} clockOffsetMs={0} lobbyExtra={ROSTER} />);
    const [sleigh, ...rest] = castSvgs(html);
    expect(rest).toHaveLength(0);
    expect(sleigh).toContain('data-cast-scene="sleigh"');
    expect(sleigh).toContain('aria-hidden="true"');
    expect(sleigh).toContain('h-full w-auto');
    const band = hiddenRegions(html).find((r) => r.includes('data-cast-band="lobby"')) ?? '';
    expect(band).toContain('data-cast-scene="sleigh"');
    expect(band).toContain('href="/media/cast/u1/head-1.png"');
    expect(band).toContain('href="/media/cast/u1/head-2.png"');
    expectDecorative(html, ['data-cast-band']);
  });

  it("phone lobby: the waving duo (host faces) above 'You're in!'", () => {
    const html = render(<LobbyScreen view={playerView()} cast={HOST_CAST} />);
    expect(castSvgs(html)).toHaveLength(1);
    expect(html).toContain('href="/media/cast/u1/head-2.png"');
    expectDecorative(html, ['data-cast-layout']);
  });
});
