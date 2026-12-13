/**
 * FE-11: the host Space/Enter shortcut only fires when focus is "nowhere in particular"
 *        (the page or the stage), never from a heading/dialog/control that got focus.
 * OPS-5: route errors show a friendly screen; a failed lazy chunk (redeploy) reloads once.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { isShortcutTarget, SHORTCUT_SCOPE_ATTR } from '../../client/src/pages/game/components/hooks.ts';
import { msSinceDialogClosed } from '../../client/src/ui/Dialog.tsx';
import { isChunkLoadError, reloadOnceForNewVersion, RouteError } from '../../client/src/ui/RouteError.tsx';

describe('host primary shortcut target (FE-11)', () => {
  const fakeEl = (attrs: string[] = []) => ({ hasAttribute: (name: string) => attrs.includes(name) });
  const body = fakeEl();
  const html = fakeEl();

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fires from the page itself or the stage container only', () => {
    vi.stubGlobal('document', { body, documentElement: html });
    expect(isShortcutTarget(body as unknown as EventTarget)).toBe(true);
    expect(isShortcutTarget(html as unknown as EventTarget)).toBe(true);
    expect(isShortcutTarget(fakeEl([SHORTCUT_SCOPE_ATTR]) as unknown as EventTarget)).toBe(true);
  });

  it('does not fire from other focused elements (e.g. the roster heading focus lands on after a kick)', () => {
    vi.stubGlobal('document', { body, documentElement: html });
    expect(isShortcutTarget(fakeEl() as unknown as EventTarget)).toBe(false);
    expect(isShortcutTarget(fakeEl(['tabindex']) as unknown as EventTarget)).toBe(false);
  });

  it('no dialog has closed yet', () => {
    expect(msSinceDialogClosed()).toBe(Infinity);
  });
});

describe('route errors (OPS-5)', () => {
  it('recognises failed lazy-chunk loads from each browser', () => {
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://x/assets/JoinPage-abc.js'))).toBe(true);
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new TypeError('error loading dynamically imported module'))).toBe(true);
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false);
  });

  it('reloads once, then not again within the guard window (no reload loop)', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    const reload = vi.fn();
    expect(reloadOnceForNewVersion(storage, reload, 1_000_000)).toBe(true);
    expect(reloadOnceForNewVersion(storage, reload, 1_010_000)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reloadOnceForNewVersion(storage, reload, 1_000_000 + 120_000)).toBe(true);
  });

  function renderError(error: unknown): string {
    const router = createMemoryRouter([{ id: 'root', path: '/', element: <p>page</p>, errorElement: <RouteError /> }], {
      initialEntries: ['/'],
      hydrationData: { errors: { root: error } },
    });
    return renderToString(<RouterProvider router={router} />);
  }

  it('a failed chunk offers the new version (no developer screen, no stack)', () => {
    const html = renderError(new TypeError('Failed to fetch dynamically imported module: /assets/LoginPage-old.js'));
    expect(html).toContain('A new version of Rally is available');
    expect(html).toContain('Reload');
    expect(html).not.toContain('Hey developer');
    expect(html).not.toContain('/assets/LoginPage-old.js');
  });

  it('any other error shows a friendly "Something went wrong" with Reload / Home', () => {
    const html = renderError(new Error('boom at Component (main.tsx:12)'));
    expect(html).toContain('Something went wrong');
    expect(html).toContain('Go to the home page');
    expect(html).not.toContain('boom at Component');
  });
});
