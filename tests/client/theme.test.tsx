/**
 * Theme switching (client/src/lib/theme.tsx + styles.css):
 *  - Viewer preference in localStorage 'rally:theme' (validated; blocked storage still works for the page).
 *  - Resolution: saved preference → server default (GET /api/config, remembered for the next load,
 *    'auto' if the request fails) → 'auto' = Christmas from 1 Dec to 6 Jan on the viewer's date.
 *  - Game overrides (useGameTheme): the latest mounted wins, unmounting restores; a preference
 *    change during a game doesn't change the game's look.
 *  - <html data-theme>, favicon and theme-color follow the applied theme; other tabs sync via 'storage'.
 *  - ThemeSwitcher: a labelled native select (Automatic / Classic / Christmas) that saves the choice.
 *  - Shell chrome: the holly ribbon only in Christmas; a switcher in AppShell and AuthLayout.
 *  - styles.css contract: both token sets, shadows that re-theme, WCAG AA text pairs in both themes.
 * Uses a tiny fake DOM (fakeDom.ts) + react-dom/client for effects, react-dom/server for markup.
 * Dates are pinned with fake timers, so nothing depends on today's date.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { createMemoryRouter, RouterProvider } from 'react-router';
import type { ThemeName, ThemePreference } from '../../shared/theme.ts';
import { installFakeDom } from './fakeDom.ts';

type ThemeModule = typeof import('../../client/src/lib/theme.tsx');

const dom = installFakeDom();
const { createRoot } = await import('react-dom/client');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

class FakeStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.map.has(k) ? (this.map.get(k) as string) : null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, String(v));
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  clear() {
    this.map.clear();
  }
}

let store: FakeStorage;
function useStorage(value: Storage | 'blocked') {
  Object.defineProperty(dom.window, 'localStorage', {
    configurable: true,
    get() {
      if (value === 'blocked') throw new DOMException('Access is denied for this document.', 'SecurityError');
      return value;
    },
  });
}

/** A new page load: re-evaluates lib/theme.tsx (and anything imported after it) from scratch. */
async function freshTheme(): Promise<ThemeModule> {
  vi.resetModules();
  return import('../../client/src/lib/theme.tsx');
}

/** Pins the viewer's local date (only Date is faked, so React's scheduler is untouched). */
function setDate(year: number, month: number, day: number) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(year, month - 1, day, 12, 0, 0));
}

function stubConfig(response: { defaultTheme?: unknown } | 'fail') {
  const fetchMock = vi.fn(async () => {
    if (response === 'fail') throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify({ maxUploadBytes: 5_000_000, signupCodeRequired: false, ...response }), { status: 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const htmlTheme = () => dom.document.documentElement.getAttribute('data-theme');

function render(node: ReactNode): string {
  const router = createMemoryRouter([{ path: '*', element: node }], { initialEntries: ['/'] });
  return renderToString(<RouterProvider router={router} />).replace(/<!-- -->/g, '');
}

type FakeEl = { nodeName: string; childNodes: FakeEl[]; getAttribute(n: string): string | null; setAttribute(n: string, v: string): void };

function findAll(node: FakeEl, name: string, out: FakeEl[] = []): FakeEl[] {
  if (node.nodeName === name) out.push(node);
  for (const c of node.childNodes) findAll(c, name, out);
  return out;
}

/** react-dom keeps the current props on each DOM node; lets us "fire" onChange without a real DOM. */
function reactProps(node: object): Record<string, unknown> {
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'));
  if (!key) throw new Error('no react props on node');
  return (node as Record<string, Record<string, unknown>>)[key];
}

// <select>/<option> need a little more than fakeDom.ts provides when react-dom sets their value.
const baseCreateElement = dom.document.createElement.bind(dom.document);
dom.document.createElement = ((tag: string) => {
  const el = baseCreateElement(tag) as unknown as FakeEl & Record<string, unknown>;
  if (tag.toLowerCase() === 'select') {
    Object.defineProperty(el, 'options', { get: () => el.childNodes.filter((c) => c.nodeName === 'OPTION') });
  }
  if (tag.toLowerCase() === 'option') {
    Object.defineProperty(el, 'value', { get: () => el.getAttribute('value') ?? '', set: (v: string) => el.setAttribute('value', v) });
  }
  return el;
}) as unknown as typeof dom.document.createElement;

/** Adds <link rel="icon"> and <meta name="theme-color"> lookups to the fake document. */
function installHead() {
  const link = dom.document.createElement('link') as unknown as FakeEl;
  link.setAttribute('rel', 'icon');
  link.setAttribute('href', '/favicon.svg');
  const meta = dom.document.createElement('meta') as unknown as FakeEl;
  meta.setAttribute('name', 'theme-color');
  meta.setAttribute('content', '#0f1229');
  Object.assign(dom.document, {
    querySelector: (sel: string) => (sel.includes('icon') ? link : sel.includes('theme-color') ? meta : null),
  });
  return { link, meta };
}

beforeEach(() => {
  store = new FakeStorage();
  useStorage(store);
  dom.document.documentElement.removeAttribute('data-theme');
  setDate(2026, 7, 1); // mid-summer: 'auto' = classic
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (dom.document as unknown as Record<string, unknown>).querySelector;
});

// ---------------------------------------------------------------------------
// Preference
// ---------------------------------------------------------------------------

describe("viewer preference (localStorage 'rally:theme')", () => {
  it('reads a saved preference at startup and ignores invalid values', async () => {
    store.setItem('rally:theme', 'christmas');
    let t = await freshTheme();
    expect(t.THEME_STORAGE_KEY).toBe('rally:theme');
    expect(t.getThemeSnapshot()).toMatchObject({ stored: 'christmas', theme: 'christmas', override: null });

    for (const junk of ['neon', 'Christmas', ' auto', '']) {
      store.setItem('rally:theme', junk);
      t = await freshTheme();
      expect(t.getThemeSnapshot()).toMatchObject({ stored: null, theme: 'classic' });
    }
  });

  it('setThemePreference saves, re-resolves and notifies; invalid values are ignored', async () => {
    const t = await freshTheme();
    const seen: ThemeName[] = [];
    const unsubscribe = t.subscribeTheme(() => seen.push(t.getThemeSnapshot().theme));

    t.setThemePreference('christmas');
    expect(store.getItem('rally:theme')).toBe('christmas');
    expect(t.getThemeSnapshot().theme).toBe('christmas');

    t.setThemePreference('christmas'); // no change → no notification
    t.setThemePreference('neon' as ThemePreference);
    expect(store.getItem('rally:theme')).toBe('christmas');

    t.setThemePreference('auto'); // explicit 'auto' is saved (follows the season, not the site default)
    expect(store.getItem('rally:theme')).toBe('auto');
    expect(t.getThemeSnapshot()).toMatchObject({ stored: 'auto', theme: 'classic' });
    expect(seen).toEqual(['christmas', 'classic']);
    unsubscribe();
  });

  it('blocked site storage: nothing is read, and a choice still applies for this page', async () => {
    useStorage('blocked');
    const t = await freshTheme();
    expect(t.getThemeSnapshot().stored).toBeNull();
    expect(() => t.setThemePreference('christmas')).not.toThrow();
    expect(t.getThemeSnapshot().theme).toBe('christmas');
  });
});

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

describe('resolution: saved preference → server default → season', () => {
  it("'auto' follows the viewer's local date: Christmas from 1 December to 6 January", async () => {
    const cases: Array<[number, number, number, ThemeName]> = [
      [2026, 11, 30, 'classic'],
      [2026, 12, 1, 'christmas'],
      [2026, 12, 31, 'christmas'],
      [2027, 1, 6, 'christmas'],
      [2027, 1, 7, 'classic'],
    ];
    for (const [y, m, d, expected] of cases) {
      setDate(y, m, d);
      const t = await freshTheme();
      expect(t.getThemeSnapshot().theme, `${y}-${m}-${d}`).toBe(expected);
    }
  });

  it('re-resolves for a new day (refreshTheme, run when the tab becomes visible)', async () => {
    setDate(2027, 1, 6);
    const t = await freshTheme();
    expect(t.getThemeSnapshot().theme).toBe('christmas');
    vi.setSystemTime(new Date(2027, 0, 7, 9));
    t.refreshTheme();
    expect(t.getThemeSnapshot().theme).toBe('classic');
  });

  it('uses the server default without a saved preference, fetches it once, and remembers it for the next load', async () => {
    const fetchMock = stubConfig({ defaultTheme: 'christmas' });
    let t = await freshTheme();
    expect(t.getThemeSnapshot()).toMatchObject({ serverDefault: 'auto', theme: 'classic' });

    await expect(t.loadServerDefaultTheme()).resolves.toBe('christmas');
    await t.loadServerDefaultTheme();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe('/api/config');
    expect(t.getThemeSnapshot()).toMatchObject({ stored: null, serverDefault: 'christmas', theme: 'christmas' });
    expect(store.getItem('rally:themeServerDefault')).toBe('christmas');

    // useTheme(): with nothing saved, the preference shown is the server default.
    function Probe() {
      const { theme, preference, serverDefault } = t.useTheme();
      return <p>{`${theme}|${preference}|${serverDefault}`}</p>;
    }
    expect(renderToString(<Probe />)).toContain('christmas|christmas|christmas');

    // Next page load: the remembered default applies before /api/config answers (no flash).
    t = await freshTheme();
    expect(t.getThemeSnapshot()).toMatchObject({ serverDefault: 'christmas', theme: 'christmas' });
  });

  it('a saved preference beats the server default', async () => {
    store.setItem('rally:theme', 'classic');
    stubConfig({ defaultTheme: 'christmas' });
    const t = await freshTheme();
    await t.loadServerDefaultTheme();
    expect(t.getThemeSnapshot()).toMatchObject({ stored: 'classic', serverDefault: 'christmas', theme: 'classic' });
  });

  it("falls back to 'auto' when /api/config fails or has no defaultTheme, and retries a failed request", async () => {
    const failing = stubConfig('fail');
    let t = await freshTheme();
    await expect(t.loadServerDefaultTheme()).resolves.toBe('auto');
    await t.loadServerDefaultTheme();
    expect(failing).toHaveBeenCalledTimes(2); // not cached after a failure
    expect(t.getThemeSnapshot()).toMatchObject({ serverDefault: 'auto', theme: 'classic' });

    stubConfig({}); // an older server
    t = await freshTheme();
    await expect(t.loadServerDefaultTheme()).resolves.toBe('auto');

    stubConfig({ defaultTheme: 'sparkly' });
    t = await freshTheme();
    await expect(t.loadServerDefaultTheme()).resolves.toBe('auto');
  });
});

// ---------------------------------------------------------------------------
// Game overrides
// ---------------------------------------------------------------------------

describe('game overrides', () => {
  it('the latest override wins; removing one (in any order) restores what is below; disposers are idempotent', async () => {
    const t = await freshTheme();
    const a = t.pushThemeOverride('christmas');
    expect(t.getThemeSnapshot()).toMatchObject({ theme: 'christmas', override: 'christmas', resolved: 'classic' });
    const b = t.pushThemeOverride('classic');
    expect(t.getThemeSnapshot().theme).toBe('classic');
    a(); // remove the lower one first
    expect(t.getThemeSnapshot().theme).toBe('classic');
    a();
    b();
    expect(t.getThemeSnapshot()).toMatchObject({ theme: 'classic', override: null });

    const c = t.pushThemeOverride('christmas');
    const d = t.pushThemeOverride('classic');
    d();
    expect(t.getThemeSnapshot().theme).toBe('christmas');
    c();
    expect(t.getThemeSnapshot().theme).toBe('classic');
    expect(t.pushThemeOverride('neon' as ThemeName)).toBeTypeOf('function');
    expect(t.getThemeSnapshot().override).toBeNull();
  });

  it("a preference change during a game doesn't change the game's look (it applies after leaving)", async () => {
    const t = await freshTheme();
    const leave = t.pushThemeOverride('christmas');
    t.setThemePreference('classic');
    expect(t.getThemeSnapshot()).toMatchObject({ theme: 'christmas', resolved: 'classic' });
    t.setThemePreference('christmas');
    t.setThemePreference('classic');
    leave();
    expect(t.getThemeSnapshot().theme).toBe('classic');
  });

  it('useGameTheme applies the game theme to <html> while mounted and restores it on unmount', async () => {
    const t = await freshTheme();
    t.initTheme();
    expect(htmlTheme()).toBe('classic');

    function Game({ theme, children }: { theme: ThemeName | null | undefined; children?: ReactNode }) {
      t.useGameTheme(theme);
      return <>{children}</>;
    }
    function Shown() {
      return <span>{t.useTheme().theme}</span>;
    }

    const root = createRoot(dom.container as unknown as Element);
    act(() => root.render(<Game theme={undefined}><Shown /></Game>));
    expect(htmlTheme()).toBe('classic');
    expect(dom.container.textContent).toBe('classic');

    act(() => root.render(<Game theme="christmas"><Shown /></Game>)); // the view arrived
    expect(htmlTheme()).toBe('christmas');
    expect(dom.container.textContent).toBe('christmas');

    // A nested game page mounted later wins; unmounting it restores the outer one.
    act(() =>
      root.render(
        <Game theme="christmas">
          <Game theme="classic">
            <Shown />
          </Game>
        </Game>,
      ),
    );
    expect(htmlTheme()).toBe('classic');
    act(() => root.render(<Game theme="christmas"><Shown /></Game>));
    expect(htmlTheme()).toBe('christmas');

    act(() => root.unmount()); // left the game page
    expect(htmlTheme()).toBe('classic');
    expect(t.getThemeSnapshot().override).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Document side effects
// ---------------------------------------------------------------------------

describe('document: data-theme, favicon, theme-color', () => {
  it('initTheme applies the saved theme before the first render; changes switch favicon and theme-color', async () => {
    const { link, meta } = installHead();
    store.setItem('rally:theme', 'christmas');
    const t = await freshTheme();
    expect(t.initTheme()).toBe('christmas');
    expect(htmlTheme()).toBe('christmas');
    expect(link.getAttribute('href')).toBe('/favicon-christmas.svg');
    expect(meta.getAttribute('content')).toBe('#072318');

    t.setThemePreference('classic');
    expect(htmlTheme()).toBe('classic');
    expect(link.getAttribute('href')).toBe('/favicon.svg');
    expect(meta.getAttribute('content')).toBe('#0f1229');
  });

  it('applyThemeToDocument is a no-op without a DOM (server render / node)', async () => {
    const t = await freshTheme();
    vi.stubGlobal('document', undefined);
    expect(() => t.applyThemeToDocument('christmas')).not.toThrow();
  });

  it("ThemeProvider loads the server default and follows other tabs through the 'storage' event", async () => {
    stubConfig({ defaultTheme: 'auto' });
    const t = await freshTheme();
    const root = createRoot(dom.container as unknown as Element);
    await act(async () => root.render(<t.ThemeProvider><span>app</span></t.ThemeProvider>));
    expect(dom.container.textContent).toBe('app');
    expect(htmlTheme()).toBe('classic');

    act(() => {
      store.setItem('rally:theme', 'christmas'); // written by another tab
      dom.window.dispatchEvent(Object.assign(new Event('storage'), { key: 'rally:theme' }));
    });
    expect(htmlTheme()).toBe('christmas');

    act(() => {
      store.clear(); // localStorage.clear() elsewhere
      dom.window.dispatchEvent(Object.assign(new Event('storage'), { key: null }));
    });
    expect(htmlTheme()).toBe('classic');
    act(() => root.unmount());
  });

  it("THEME_COLORS are each theme's stage-900 and both favicons exist (the classic one is the original mark)", async () => {
    const t = await freshTheme();
    const tokens = themeTokens();
    expect(t.THEME_COLORS.classic).toBe(tokens.classic.get('--color-stage-900'));
    expect(t.THEME_COLORS.christmas).toBe(tokens.christmas.get('--color-stage-900'));
    for (const href of Object.values(t.THEME_FAVICONS)) {
      expect(existsSync(fileURLToPath(new URL(`../../client/public${href}`, import.meta.url))), href).toBe(true);
    }
    const classicIcon = readFileSync(fileURLToPath(new URL('../../client/public/favicon.svg', import.meta.url)), 'utf8');
    expect(classicIcon).toContain('fill="#0f1229"');
    expect(classicIcon).not.toMatch(/#072318|#d73640/);
    const html = readFileSync(fileURLToPath(new URL('../../client/index.html', import.meta.url)), 'utf8');
    expect(html).toContain('<meta name="theme-color" content="#0f1229" />');
  });
});

// ---------------------------------------------------------------------------
// ThemeSwitcher
// ---------------------------------------------------------------------------

describe('ThemeSwitcher', () => {
  it('is a labelled native select with Automatic / Classic / Christmas, showing the preference', async () => {
    const t = await freshTheme();
    const html = renderToString(<t.ThemeSwitcher />);
    const id = html.match(/<select[^>]*\bid="([^"]+)"/)?.[1];
    expect(id).toBeTruthy();
    expect(html).toContain(`<label for="${id}" class="sr-only">Theme</label>`);
    expect(html).toMatch(/<option value="auto" selected="">Automatic<\/option>/);
    expect(html).toContain('<option value="classic">Classic</option>');
    expect(html).toContain('<option value="christmas">Christmas</option>');
    // 'auto' is explained to screen readers (and says what it resolves to today).
    const descId = html.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(descId).toBe(`${id}-desc`);
    expect(html).toContain(`id="${descId}"`);
    expect(html).toContain('Christmas from 1 December to 6 January, Classic the rest of the year (now Classic).');
    // Decorative icons are hidden from assistive tech.
    expect(html.match(/<svg[^>]*aria-hidden="true"/g)?.length).toBe(2);
  });

  it('explains a game override, and tone forces the surface styles', async () => {
    const t = await freshTheme();
    t.setThemePreference('classic');
    const leave = t.pushThemeOverride('christmas');
    const html = renderToString(<t.ThemeSwitcher className="ml-2" tone="stage" />);
    expect(html).toMatch(/<option value="classic" selected="">/);
    expect(html).toContain('This game uses the Christmas look chosen by the host.');
    expect(html).toMatch(/class="relative inline-flex shrink-0 items-center stage ml-2"/);
    leave();
    const light = renderToString(<t.ThemeSwitcher tone="light" />);
    expect(light).toContain('items-center on-light');
    expect(light).not.toContain('aria-describedby'); // nothing to explain for a fixed choice
  });

  it('choosing an option saves the preference and re-themes the page', async () => {
    const t = await freshTheme();
    t.initTheme();
    const root = createRoot(dom.container as unknown as Element);
    act(() => root.render(<t.ThemeSwitcher />));
    const [select] = findAll(dom.container as unknown as FakeEl, 'SELECT');
    const onChange = reactProps(select).onChange as (e: { target: { value: string } }) => void;
    act(() => onChange({ target: { value: 'christmas' } }));
    expect(store.getItem('rally:theme')).toBe('christmas');
    expect(htmlTheme()).toBe('christmas');
    act(() => onChange({ target: { value: 'bogus' } }));
    expect(store.getItem('rally:theme')).toBe('christmas');
    act(() => root.unmount());
  });
});

// ---------------------------------------------------------------------------
// Shell chrome
// ---------------------------------------------------------------------------

describe('shell chrome', () => {
  it('AuthLayout: a theme switcher in both themes, the holly ribbon only in Christmas', async () => {
    const t = await freshTheme();
    const { AuthLayout } = await import('../../client/src/ui/AuthLayout.tsx');
    const page = () => render(<AuthLayout title="Sign in">form</AuthLayout>);
    let html = page();
    expect(html).toContain('data-theme-switcher=""');
    expect(html).not.toContain('holly-stripe');
    t.setThemePreference('christmas');
    html = page();
    expect(html).toContain('data-theme-switcher=""');
    expect(html).toContain('holly-stripe');
  });

  it('AppShell: switcher in the top bar from lg up and in a footer below it; holly ribbon only in Christmas', async () => {
    const t = await freshTheme();
    const { AppShell } = await import('../../client/src/ui/AppShell.tsx');
    const { AuthProvider } = await import('../../client/src/lib/auth.tsx');
    const { ToastProvider } = await import('../../client/src/ui/Toast.tsx');
    const page = () => {
      vi.stubGlobal('document', undefined); // a server render: ToastProvider only portals in a browser
      try {
        return render(
          <AuthProvider>
            <ToastProvider>
              <AppShell>content</AppShell>
            </ToastProvider>
          </AuthProvider>,
        );
      } finally {
        vi.unstubAllGlobals();
      }
    };
    let html = page();
    expect(html.match(/data-theme-switcher=""/g)?.length).toBe(2);
    // The top-bar switcher hides below lg via a media variant; a bare `hidden` would lose to its own inline-flex.
    expect(html).toMatch(/<header[\s\S]*class="relative inline-flex shrink-0 items-center max-lg:hidden"[\s\S]*<\/header>/);
    expect(html).not.toMatch(/class="[^"]*\binline-flex\b[^"]*\bhidden lg:inline-flex\b/);
    expect(html).toMatch(/<footer class="[^"]*lg:hidden"/);
    expect(html).not.toContain('holly-stripe');
    t.setThemePreference('christmas');
    html = page();
    expect(html).toContain('holly-stripe');
  });
});

// ---------------------------------------------------------------------------
// Wiring (source-level): launch sends the theme, game pages override it
// ---------------------------------------------------------------------------

describe('wiring', () => {
  const src = (rel: string) => readFileSync(fileURLToPath(new URL(`../../client/src/${rel}`, import.meta.url)), 'utf8');

  it("starting a game sends the host's applied theme", () => {
    expect(src('pages/DashboardPage.tsx')).toMatch(/apiPost<SessionCreated>\(`\/api\/quizzes\/\$\{encodeURIComponent\(quiz\.id\)\}\/sessions`, \{ theme \}\)/);
    expect(src('pages/editor/QuizEditorPage.tsx')).toMatch(/apiPost<SessionCreated>\(quizApi\(quizId, '\/sessions'\), \{ theme \}\)/);
  });

  it('host, projector and player pages show the game theme', () => {
    expect(src('pages/game/HostSessionPage.tsx')).toContain('useGameTheme(view?.theme)');
    expect(src('pages/game/DisplayPage.tsx')).toContain('useGameTheme(view?.theme)');
    const join = src('pages/game/JoinPage.tsx');
    expect(join).toContain('setGameTheme(lookup.theme)');
    expect(join).toContain('useGameTheme(viewTheme ?? gameTheme)');
  });

  it('main.tsx applies the theme before rendering and wraps the app in ThemeProvider', () => {
    const main = src('main.tsx');
    expect(main.indexOf('initTheme();')).toBeGreaterThan(0);
    expect(main.indexOf('initTheme();')).toBeLessThan(main.indexOf('createRoot('));
    expect(main).toMatch(/<ThemeProvider>\s*<AuthProvider>/);
  });
});

// ---------------------------------------------------------------------------
// styles.css contract
// ---------------------------------------------------------------------------

const css = readFileSync(fileURLToPath(new URL('../../client/src/styles.css', import.meta.url)), 'utf8');

/** Text of the first `{…}` block after `start` (balanced braces). */
function blockAfter(start: string): string {
  const at = css.indexOf(start);
  if (at < 0) throw new Error(`no ${start}`);
  let i = css.indexOf('{', at) + 1;
  const from = i;
  for (let depth = 1; depth > 0; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') depth--;
  }
  return css.slice(from, i - 1);
}

function decls(block: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of block.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)) out.set(m[1], m[2].trim());
  return out;
}

function themeTokens() {
  const theme = decls(blockAfter('@theme {'));
  const rootBlock = decls(blockAfter(':root,\n  :host {'));
  const xmasBlock = decls(blockAfter('[data-theme="christmas"] {'));
  const classic = new Map([...theme, ...rootBlock]);
  const christmas = new Map([...classic, ...xmasBlock]);
  return { theme, rootBlock, xmasBlock, classic, christmas };
}

function luminance(hex: string): number {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? [...h].map((c) => c + c).join('') : h;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

describe('styles.css: two token sets', () => {
  const { theme, rootBlock, xmasBlock, classic, christmas } = themeTokens();

  it('imports both themes’ fonts and defines the theme variants', () => {
    for (const pkg of ['@fontsource-variable/inter', '@fontsource-variable/bricolage-grotesque', '@fontsource-variable/fredoka', '@fontsource-variable/nunito']) {
      expect(css).toContain(`@import "${pkg}`);
    }
    expect(classic.get('--font-sans')).toMatch(/^"Inter Variable"/);
    expect(classic.get('--font-display')).toMatch(/^"Bricolage Grotesque Variable"/);
    expect(christmas.get('--font-sans')).toMatch(/^"Nunito Variable"/);
    expect(christmas.get('--font-display')).toMatch(/^"Fredoka Variable"/);
    expect(css).toContain('@custom-variant christmas');
    expect(css).toContain('@custom-variant classic');
  });

  it('the default (classic) values are the original design', () => {
    expect(classic.get('--color-ink')).toBe('#0f1229');
    expect(classic.get('--color-paper')).toBe('#f4f5fb');
    expect(classic.get('--color-cobalt')).toBe('#2f5bea');
    expect(classic.get('--color-opt-a')).toBe('#ff7a2f');
    expect(classic.get('--radius-card')).toBe('1.25rem');
    expect(classic.get('--rally-shadow-key')).toBe('0 3px 0 0 var(--color-ink)');
    expect(christmas.get('--color-ink')).toBe('#14261c');
    expect(christmas.get('--radius-card')).toBe('1.75rem');
  });

  it('every christmas override re-values an existing token (no typos, nothing only one theme has)', () => {
    for (const name of xmasBlock.keys()) {
      expect(theme.has(name) || rootBlock.has(name), name).toBe(true);
    }
  });

  it('shadows re-theme: each --shadow-* token points at a --rally-shadow-* that both themes set', () => {
    const shadows = [...theme.keys()].filter((k) => k.startsWith('--shadow-') && k !== '--shadow-glow');
    expect(shadows.length).toBeGreaterThanOrEqual(9);
    for (const name of shadows) {
      const target = `--rally-${name.slice(2)}`;
      expect(theme.get(name), name).toBe(`var(${target})`);
      expect(rootBlock.has(target), `classic ${target}`).toBe(true);
      expect(xmasBlock.has(target), `christmas ${target}`).toBe(true);
    }
  });

  it('custom utilities and base rules carry their christmas recipe with the same specificity', () => {
    for (const utility of ['stage-bg', 'scoreboard', 'type-display']) {
      expect(blockAfter(`@utility ${utility} {`), utility).toContain(':where([data-theme="christmas"]) &');
    }
    expect(css).toContain(':where([data-theme="christmas"]) body');
    expect(css).toContain(':where([data-theme="christmas"]) :is(h1, h2, h3)');
  });

  it('keeps WCAG AA text contrast in both themes (incl. the classic info colour)', () => {
    const pairs: Array<[string, string]> = [
      ['--color-ink', '--color-paper'],
      ['--color-ink-muted', '--color-paper'],
      ['--color-ink-subtle', '--color-surface'],
      ['--color-info', '--color-info-soft'],
      ['--color-info', '--color-paper'],
      ['--color-info', '--color-surface'],
      ['--color-cobalt-strong', '--color-paper'],
      ['--color-good', '--color-good-soft'],
      ['--color-warn', '--color-warn-soft'],
      ['--color-bad', '--color-bad-soft'],
      ['--color-stage-200', '--color-stage-800'],
      ['--color-stage-300', '--color-stage-800'],
      ['--color-ink', '--color-flare'],
      ...(['a', 'b', 'c', 'd', 'e', 'f'] as const).map((l): [string, string] => [`--color-on-opt-${l}`, `--color-opt-${l}`]),
    ];
    for (const [name, tokens] of [['classic', classic], ['christmas', christmas]] as const) {
      for (const [fg, bg] of pairs) {
        const ratio = contrast(tokens.get(fg) as string, tokens.get(bg) as string);
        expect(ratio, `${name}: ${fg} on ${bg} = ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    // Classic info is the original cobalt-strong blue family.
    expect(classic.get('--color-info')).toBe(classic.get('--color-cobalt-strong'));
  });
});
