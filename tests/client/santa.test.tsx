/**
 * Santa: Rally's cartoon Santa mascot (home page wreath, lobby banner, podium), and Santa mode,
 * where the host's photo becomes Santa's face on the projector.
 *
 *  - SantaHost without a photo draws the cartoon Santa (wink in the lobby, belly laugh on the
 *    podium); it replaced the old star mascot everywhere it used to appear.
 *  - lib/santaPhoto.ts: save / load / clear / adjust validation, quota + blocked-storage errors,
 *    the canvas crop pipeline (stubbed decode + canvas), live sync (same tab and other tabs via
 *    the 'storage' event) and the useSantaPhoto() hook, all on a fake localStorage.
 *  - Privacy: the photo is only ever a data: URL kept in localStorage; no network APIs are referenced,
 *    and players' phone screens never ask for it.
 *  - SantaHost / JoinBanner / Podium / Santa dialog rendered with react-dom/server (+ a tiny fake DOM
 *    for the hook and the speech-bubble timer).
 *  - Santa belongs to the Christmas theme: these tests pin the applied theme to 'christmas'
 *    through the real theme store (setTestTheme, so they never depend on today's date), and the
 *    "classic theme" block checks that Santa, the Santa mode button and the photo all stay out of
 *    the classic look while the saved photo is kept for the next Christmas game.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { createMemoryRouter, RouterProvider } from 'react-router';
import type { HostView, LeaderboardEntry } from '../../shared/types.ts';
import { DEFAULT_CAST } from '../../shared/cast.ts';
import { resetTestTheme, setTestTheme as setTheme } from './themeTestUtils.ts';
import {
  clearSantaPhoto,
  DEFAULT_SANTA_ADJUST,
  getSantaPhotoSnapshot,
  isSantaDataUrl,
  loadSantaAdjust,
  loadSantaPhoto,
  normalizeSantaAdjust,
  saveSantaAdjust,
  saveSantaPhoto,
  SANTA_ADJUST_KEY,
  SANTA_PHOTO_KEY,
  SANTA_PHOTO_MAX_BYTES,
  SantaPhotoError,
  squareCrop,
  storeSantaPhoto,
  subscribeSantaPhoto,
  useSantaPhoto,
  validateSantaFile,
  type SantaPhoto,
} from '../../client/src/lib/santaPhoto.ts';
import { SANTA_LINES, SANTA_LINE_MS, SantaHost } from '../../client/src/game-ui/SantaHost.tsx';
import { JoinBanner, Podium } from '../../client/src/game-ui/index.ts';
import { AuthProvider } from '../../client/src/lib/auth.tsx';
import HomePage from '../../client/src/pages/HomePage.tsx';
import {
  HostControlBar,
  hostPrimaryAction,
  SANTA_PRIVACY_LINE,
  SantaModeDialog,
  SantaModeFields,
} from '../../client/src/pages/game/components/HostControlBar.tsx';
import { installFakeDom } from './fakeDom.ts';

const dom = installFakeDom();
const { createRoot } = await import('react-dom/client');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** 1×1 PNG. */
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const jpeg = (fill: string, n = 40) => `data:image/jpeg;base64,${fill.repeat(n)}`;

/** In-memory Storage with an optional character quota (counts keys + values, like browsers roughly do). */
class FakeStorage implements Storage {
  private map = new Map<string, string>();
  quota = Infinity;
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
    const value = String(v);
    let total = 0;
    for (const [key, val] of this.map) if (key !== k) total += key.length + val.length;
    if (total + k.length + value.length > this.quota) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    this.map.set(k, value);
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

/** What the browser fires in OTHER tabs after a localStorage write. */
function storageEvent(key: string | null) {
  return Object.assign(new Event('storage'), { key });
}

function render(node: ReactNode): string {
  const router = createMemoryRouter([{ path: '*', element: node }], { initialEntries: ['/'] });
  return renderToString(<RouterProvider router={router} />).replace(/<!-- -->/g, '');
}

async function rejection(p: Promise<unknown>): Promise<SantaPhotoError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(SantaPhotoError);
    return err as SantaPhotoError;
  }
  throw new Error('expected a rejection');
}

function thrown(fn: () => unknown): SantaPhotoError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(SantaPhotoError);
    return err as SantaPhotoError;
  }
  throw new Error('expected an error');
}

beforeEach(() => {
  store = new FakeStorage();
  useStorage(store);
  setTheme('christmas');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  resetTestTheme();
});

// ---------------------------------------------------------------------------
// Storage helpers
// ---------------------------------------------------------------------------

describe('santaPhoto storage', () => {
  it('saves, loads and clears the photo and its transform (two localStorage keys)', () => {
    expect(loadSantaPhoto()).toBeNull();
    const saved = storeSantaPhoto(PNG, { zoom: 1.4 });
    expect(saved).toEqual({ dataUrl: PNG, adjust: { zoom: 1.4, offsetY: 0, glasses: false } });
    expect(store.getItem(SANTA_PHOTO_KEY)).toBe(PNG);
    expect(JSON.parse(store.getItem(SANTA_ADJUST_KEY) ?? '')).toEqual({ zoom: 1.4, offsetY: 0, glasses: false });
    expect(loadSantaPhoto()).toEqual(saved);
    expect(SANTA_PHOTO_KEY).toBe('rally:santa-photo');
    expect(SANTA_ADJUST_KEY).toBe('rally:santa-photo-adjust');

    clearSantaPhoto();
    expect(store.getItem(SANTA_PHOTO_KEY)).toBeNull();
    expect(store.getItem(SANTA_ADJUST_KEY)).toBeNull();
    expect(loadSantaPhoto()).toBeNull();
  });

  it('validates the transform: zoom 1–2, offsetY -30…30, glasses only when true', () => {
    expect(normalizeSantaAdjust({ zoom: 9, offsetY: -99, glasses: 'yes' })).toEqual({ zoom: 2, offsetY: -30, glasses: false });
    expect(normalizeSantaAdjust({ zoom: 0.2, offsetY: 99, glasses: true })).toEqual({ zoom: 1, offsetY: 30, glasses: true });
    expect(normalizeSantaAdjust({ zoom: '1.456', offsetY: '-12.34' })).toEqual({ zoom: 1.46, offsetY: -12.3, glasses: false });
    expect(normalizeSantaAdjust({ zoom: Number.NaN, offsetY: Infinity })).toEqual(DEFAULT_SANTA_ADJUST);
    expect(normalizeSantaAdjust(null)).toEqual(DEFAULT_SANTA_ADJUST);
    expect(normalizeSantaAdjust('nonsense')).toEqual(DEFAULT_SANTA_ADJUST);
  });

  it('saveSantaAdjust merges, clamps and persists; broken stored JSON falls back to defaults', () => {
    storeSantaPhoto(PNG);
    expect(saveSantaAdjust({ zoom: 1.5 })).toEqual({ zoom: 1.5, offsetY: 0, glasses: false });
    expect(saveSantaAdjust({ offsetY: -45, glasses: true })).toEqual({ zoom: 1.5, offsetY: -30, glasses: true });
    expect(loadSantaPhoto()?.adjust).toEqual({ zoom: 1.5, offsetY: -30, glasses: true });

    store.setItem(SANTA_ADJUST_KEY, '{not json');
    expect(loadSantaAdjust()).toEqual(DEFAULT_SANTA_ADJUST);
    expect(loadSantaPhoto()?.adjust).toEqual(DEFAULT_SANTA_ADJUST);
  });

  it('only base64 data: image URLs are accepted or rendered (never anything that could hit the network)', () => {
    expect(isSantaDataUrl(PNG)).toBe(true);
    expect(isSantaDataUrl(jpeg('AbC+/9'))).toBe(true);
    for (const bad of [
      'https://example.com/me.jpg',
      '//example.com/me.jpg',
      '/media/me.jpg',
      'blob:https://rally.test/123',
      'javascript:alert(1)',
      'data:text/html;base64,PGgxPg==',
      'data:image/svg+xml;base64,PHN2Zz4=',
      'data:image/png;base64,abc def',
      '',
      null,
      42,
    ]) {
      expect(isSantaDataUrl(bad)).toBe(false);
    }
    // A tampered value in storage is ignored, not rendered.
    store.setItem(SANTA_PHOTO_KEY, 'https://tracker.example/pixel.gif');
    expect(loadSantaPhoto()).toBeNull();
    expect(getSantaPhotoSnapshot()).toBeNull();
    expect(thrown(() => storeSantaPhoto('https://example.com/me.jpg')).code).toBe('decode');
  });

  it('checks the picked file: PNG/JPEG/WebP/GIF up to 10 MB, friendly messages otherwise', () => {
    for (const type of ['image/png', 'image/jpeg', 'image/webp', 'image/gif']) {
      expect(() => validateSantaFile({ type, size: 1234 })).not.toThrow();
    }
    expect(thrown(() => validateSantaFile({ type: 'image/svg+xml', size: 100 })).code).toBe('type');
    expect(thrown(() => validateSantaFile({ type: 'text/plain', size: 100 })).message).toMatch(/PNG, JPEG, WebP or GIF/);
    expect(thrown(() => validateSantaFile({ type: 'image/heic', size: 100 })).message).toMatch(/HEIC/);
    expect(thrown(() => validateSantaFile({ type: 'image/png', size: SANTA_PHOTO_MAX_BYTES + 1 })).message).toMatch(/10 MB/);
    expect(thrown(() => validateSantaFile({ type: 'image/png', size: 0 })).code).toBe('empty');
    expect(thrown(() => validateSantaFile(null)).code).toBe('empty');
  });

  it('centre-crops to a square and never upscales past 360px', () => {
    expect(squareCrop(800, 600)).toEqual({ sx: 100, sy: 0, side: 600, out: 360 });
    expect(squareCrop(1080, 1920)).toEqual({ sx: 0, sy: 420, side: 1080, out: 360 });
    expect(squareCrop(200, 300)).toEqual({ sx: 0, sy: 50, side: 200, out: 200 });
  });

  it('a full storage reports a quota error and keeps the previous photo', () => {
    storeSantaPhoto(jpeg('A', 20));
    store.setItem('other-app', 'x'.repeat(100));
    store.quota = 300;
    const err = thrown(() => storeSantaPhoto(jpeg('B', 300)));
    expect(err.code).toBe('quota');
    expect(err.message).toMatch(/storage .*full/i);
    expect(loadSantaPhoto()?.dataUrl).toBe(jpeg('A', 20));
    // A photo that fits replaces the old one.
    expect(storeSantaPhoto(jpeg('C', 30)).dataUrl).toBe(jpeg('C', 30));
    expect(loadSantaPhoto()?.dataUrl).toBe(jpeg('C', 30));
  });

  it('blocked site storage: nothing loads, saving explains why', () => {
    useStorage('blocked');
    expect(loadSantaPhoto()).toBeNull();
    expect(getSantaPhotoSnapshot()).toBeNull();
    expect(thrown(() => storeSantaPhoto(PNG)).code).toBe('storage');
    expect(thrown(() => saveSantaAdjust({ zoom: 1.2 })).code).toBe('storage');
    expect(() => clearSantaPhoto()).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// saveSantaPhoto: decode → square crop → JPEG data: URL → localStorage
// ---------------------------------------------------------------------------

describe('saveSantaPhoto (local canvas pipeline)', () => {
  function stubCanvas(dataUrl = jpeg('Q')) {
    const ctx = { fillStyle: '', imageSmoothingEnabled: false, imageSmoothingQuality: 'low', fillRect: vi.fn(), drawImage: vi.fn() };
    const canvas = { width: 0, height: 0, getContext: vi.fn(() => ctx), toDataURL: vi.fn(() => dataUrl) };
    const original = dom.document.createElement.bind(dom.document);
    vi.spyOn(dom.document, 'createElement').mockImplementation(((tag: string) => (tag === 'canvas' ? canvas : original(tag))) as never);
    return { ctx, canvas };
  }

  it('crops a landscape photo to a centred 360px square JPEG (quality 0.85) and stores it', async () => {
    const bitmap = { width: 800, height: 600, close: vi.fn() };
    vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap));
    const { ctx, canvas } = stubCanvas();
    saveSantaAdjust({ glasses: true, zoom: 1.8 });

    const file = new File([new Uint8Array([137, 80, 78, 71])], 'me.png', { type: 'image/png' });
    const saved = await saveSantaPhoto(file);

    expect(canvas.width).toBe(360);
    expect(canvas.height).toBe(360);
    expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 360, 360); // white behind transparent pixels
    expect(ctx.drawImage).toHaveBeenCalledWith(bitmap, 100, 0, 600, 600, 0, 0, 360, 360);
    expect(canvas.toDataURL).toHaveBeenCalledWith('image/jpeg', 0.85);
    expect(bitmap.close).toHaveBeenCalled();
    // New photo: zoom/offset reset, the spectacles choice is kept.
    expect(saved).toEqual({ dataUrl: jpeg('Q'), adjust: { zoom: 1, offsetY: 0, glasses: true } });
    expect(loadSantaPhoto()).toEqual(saved);
  });

  it('rejects unreadable images with a friendly decode error and stores nothing', async () => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => {
        throw new Error('InvalidStateError');
      }),
    );
    stubCanvas();
    const err = await rejection(saveSantaPhoto(new File([new Uint8Array([1, 2, 3])], 'broken.jpg', { type: 'image/jpeg' })));
    expect(err.code).toBe('decode');
    expect(err.message).toMatch(/couldn't open that image/i);
    expect(loadSantaPhoto()).toBeNull();
  });

  it('rejects wrong types and huge files before decoding anything', async () => {
    const decode = vi.fn();
    vi.stubGlobal('createImageBitmap', decode);
    expect((await rejection(saveSantaPhoto(new File(['hello'], 'notes.txt', { type: 'text/plain' })))).code).toBe('type');
    const huge = { type: 'image/jpeg', size: SANTA_PHOTO_MAX_BYTES + 1 } as unknown as Blob;
    expect((await rejection(saveSantaPhoto(huge))).code).toBe('size');
    expect(decode).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Live sync
// ---------------------------------------------------------------------------

describe('santaPhoto live sync', () => {
  it('notifies subscribers on save / adjust / clear in this tab', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeSantaPhoto(listener);
    storeSantaPhoto(PNG);
    saveSantaAdjust({ zoom: 1.2 });
    clearSantaPhoto();
    expect(listener).toHaveBeenCalledTimes(3);
    unsubscribe();
    storeSantaPhoto(PNG);
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("follows another tab's changes through the 'storage' event (e.g. the /display projector tab)", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeSantaPhoto(listener);
    expect(getSantaPhotoSnapshot()).toBeNull();

    // The host tab wrote the photo; this tab only sees the storage event.
    store.setItem(SANTA_PHOTO_KEY, PNG);
    dom.window.dispatchEvent(storageEvent(SANTA_PHOTO_KEY));
    expect(listener).toHaveBeenCalledTimes(1);
    const snap = getSantaPhotoSnapshot();
    expect(snap).toEqual({ dataUrl: PNG, adjust: DEFAULT_SANTA_ADJUST });
    expect(getSantaPhotoSnapshot()).toBe(snap); // stable identity until something changes

    store.setItem(SANTA_ADJUST_KEY, JSON.stringify({ zoom: 1.7, offsetY: 8 }));
    dom.window.dispatchEvent(storageEvent(SANTA_ADJUST_KEY));
    expect(listener).toHaveBeenCalledTimes(2);
    expect(getSantaPhotoSnapshot()?.adjust).toEqual({ zoom: 1.7, offsetY: 8, glasses: false });

    dom.window.dispatchEvent(storageEvent('rally:something-else'));
    expect(listener).toHaveBeenCalledTimes(2);

    store.clear();
    dom.window.dispatchEvent(storageEvent(null)); // localStorage.clear() elsewhere
    expect(listener).toHaveBeenCalledTimes(3);
    expect(getSantaPhotoSnapshot()).toBeNull();

    unsubscribe();
    dom.window.dispatchEvent(storageEvent(SANTA_PHOTO_KEY));
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('useSantaPhoto() re-renders on changes from this tab and from other tabs', () => {
    function Probe() {
      const photo = useSantaPhoto();
      return <p>{photo ? `photo zoom=${photo.adjust.zoom}` : 'no photo'}</p>;
    }
    const root = createRoot(dom.container as unknown as Element);
    act(() => root.render(<Probe />));
    expect(dom.container.textContent).toBe('no photo');

    act(() => {
      storeSantaPhoto(PNG);
    });
    expect(dom.container.textContent).toBe('photo zoom=1');

    act(() => {
      store.setItem(SANTA_ADJUST_KEY, JSON.stringify({ zoom: 1.5 }));
      dom.window.dispatchEvent(storageEvent(SANTA_ADJUST_KEY));
    });
    expect(dom.container.textContent).toBe('photo zoom=1.5');

    act(() => clearSantaPhoto());
    expect(dom.container.textContent).toBe('no photo');
    act(() => root.unmount());
  });
});

// ---------------------------------------------------------------------------
// Privacy guards (source-level)
// ---------------------------------------------------------------------------

describe('Santa mode privacy', () => {
  const src = (rel: string) => readFileSync(fileURLToPath(new URL(`../../client/src/${rel}`, import.meta.url)), 'utf8');
  const NETWORK = /\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource|socket\.io|\bio\(|lib\/api|lib\/socket|gameClient/;

  it('santaPhoto.ts and SantaHost.tsx reference no network APIs', () => {
    expect(src('lib/santaPhoto.ts')).not.toMatch(NETWORK);
    expect(src('game-ui/SantaHost.tsx')).not.toMatch(NETWORK);
    expect(src('lib/santaPhoto.ts')).toContain('localStorage');
  });

  it("players' phone screens never ask for the photo", () => {
    for (const file of ['pages/game/components/PlayerScreens.tsx', 'pages/game/JoinPage.tsx']) {
      expect(src(file)).not.toMatch(/santa/i);
    }
  });

  it('the home page only ever shows the cartoon Santa, even with a photo saved in this browser', () => {
    storeSantaPhoto(PNG);
    const html = render(
      <AuthProvider>
        <HomePage />
      </AuthProvider>,
    );
    expect(html).toContain('data-santa-face="cartoon"');
    expect(html).not.toContain(PNG);
    expect(html).not.toContain('data-santa-face="photo"');
    expect(src('pages/HomePage.tsx')).not.toMatch(/useSantaPhoto|santaPhoto/);
  });
});

// ---------------------------------------------------------------------------
// Cartoon Santa replaces the star mascot; no cocoa brown in the Christmas art
// ---------------------------------------------------------------------------

describe('Christmas mascot and palette', () => {
  const src = (rel: string) => readFileSync(fileURLToPath(new URL(`../../client/src/${rel}`, import.meta.url)), 'utf8');

  it('the home page wreath, lobby banner and podium show Santa, not the old star (Twinkle)', () => {
    const home = render(
      <AuthProvider>
        <HomePage />
      </AuthProvider>,
    );
    expect(home).not.toContain('festive-twinkle');
    expect(home).toContain('data-santa-expression="wink"');
    for (const file of ['pages/HomePage.tsx', 'game-ui/JoinBanner.tsx', 'game-ui/Podium.tsx']) {
      expect(src(file)).not.toMatch(/<Twinkle\b/);
    }
  });

  it('no cocoa brown is left in the mascot art, and the stage corner glow is a cool berry red', () => {
    for (const file of ['game-ui/Festive.tsx', 'game-ui/SantaHost.tsx', 'game-ui/StageBackground.tsx']) {
      expect(src(file)).not.toMatch(/#3a2414|cocoa night/i);
    }
    const css = src('styles.css');
    expect(css).toContain('radial-gradient(ellipse 60% 50% at 0% 100%, rgb(255 40 120 / 0.22), transparent 72%)');
    expect(css).not.toContain('rgb(232 44 88');
  });
});

// ---------------------------------------------------------------------------
// SantaHost (server render)
// ---------------------------------------------------------------------------

describe('SantaHost', () => {
  it('without a photo: the drawn cartoon Santa (decorative, no <img>), winking in the lobby, laughing on the podium', () => {
    const html = renderToString(<SantaHost mood="lobby" />);
    expect(html).toMatch(/<div data-santa-avatar="" data-santa-face="cartoon" aria-hidden="true"/);
    expect(html).toContain('data-santa-expression="wink"');
    expect(html).not.toContain('<img');
    expect(html).toContain(SANTA_LINES.lobby[0]);
    expect(html).toMatch(/<div aria-hidden="true" data-santa-bubble=""/);
    expect(html).toContain('motion-safe:animate-bob');

    const podium = renderToString(<SantaHost photo={null} mood="podium" bubble="none" />);
    expect(podium).toContain('data-santa-expression="laugh"');
    expect(podium).not.toContain('data-santa-bubble');
  });

  it('a non-data: URL is never loaded (cartoon instead); fallback="none" renders nothing without a valid photo', () => {
    const tampered = renderToString(<SantaHost photo="https://example.com/me.jpg" />);
    expect(tampered).toContain('data-santa-face="cartoon"');
    expect(tampered).not.toContain('<img');
    expect(tampered).not.toContain('example.com');
    expect(renderToString(<SantaHost photo={null} fallback="none" />)).toBe('');
    expect(renderToString(<SantaHost photo={undefined} mood="podium" fallback="none" />)).toBe('');
    expect(renderToString(<SantaHost photo="https://example.com/me.jpg" fallback="none" />)).toBe('');
    expect(renderToString(<SantaHost photo={PNG} fallback="none" />)).toContain('data-santa-face="photo"');
  });

  it('lobby: photo with alt text, hat/beard overlay and a decorative speech bubble', () => {
    const html = renderToString(<SantaHost photo={PNG} mood="lobby" />);
    expect(html).toMatch(/<div data-santa-avatar="" data-santa-face="photo" class=/); // not aria-hidden
    expect(html).not.toContain('data-santa-expression');
    expect(html).toContain('alt="Your host as Santa"');
    expect(html).toContain(`src="${PNG}"`);
    expect(html).toContain(SANTA_LINES.lobby[0]);
    expect(SANTA_LINES.lobby[0]).toBe('Ho ho ho! Phones out, elves!');
    expect(html).toMatch(/<div aria-hidden="true" data-santa-bubble=""/);
    expect(html).toMatch(/<svg viewBox="0 0 200 200" aria-hidden="true"/);
    expect(html).toContain('pointer-events-none');
    expect(html).toContain('motion-safe:animate-bob');
    expect(html).not.toContain('data-santa-glasses');
    expect(html).toContain('translateY(0%) scale(1)');
  });

  it('podium: podium jokes; spectacles, transform clamping, alt and bubble options', () => {
    const html = renderToString(<SantaHost photo={PNG} mood="podium" adjust={{ zoom: 9, offsetY: -12, glasses: true }} alt="Coach as Santa" />);
    expect(html).toContain(SANTA_LINES.podium[0]);
    expect(SANTA_LINES.podium).toContain('Nice list: confirmed.');
    expect(html).toContain('data-santa-glasses');
    expect(html).toContain('translateY(-12%) scale(2)');
    expect(html).toContain('alt="Coach as Santa"');

    const quiet = renderToString(<SantaHost photo={PNG} bubble="none" animated={false} size={96} />);
    expect(quiet).not.toContain('data-santa-bubble');
    expect(quiet).not.toContain('animate-');
    expect(quiet).toContain('width:96px;height:96px');
  });

  it('jokes are short and kind', () => {
    for (const line of [...SANTA_LINES.lobby, ...SANTA_LINES.podium]) {
      expect(line.length).toBeLessThanOrEqual(60);
      expect(line).not.toMatch(/\b(fat|ugly|old|bald|stupid|dumb|loser)\b/i);
      // Nobody gets called naughty in front of their colleagues.
      expect(line).not.toMatch(/naughty/i);
      // Reindeer names are popular nicknames: a joke about "Rudolph" could land on a real player.
      expect(line).not.toMatch(/\b(rudolph|dasher|dancer|prancer|vixen|comet|cupid|donner|blitzen)\b/i);
    }
    expect(SANTA_LINES.podium).toContain('Everyone else: still on the nice list. Probably.');
  });
});

// ---------------------------------------------------------------------------
// SantaHost speech bubble timing (client render on the fake DOM)
// ---------------------------------------------------------------------------

describe('SantaHost speech bubble', () => {
  function mount(reducedMotion: boolean) {
    Object.assign(dom.window, {
      setInterval: (fn: () => void, ms: number) => globalThis.setInterval(fn, ms),
      clearInterval: (id: ReturnType<typeof setInterval>) => globalThis.clearInterval(id),
      matchMedia: () => ({ matches: reducedMotion, addEventListener() {}, removeEventListener() {} }),
    });
    const root = createRoot(dom.container as unknown as Element);
    act(() => root.render(<SantaHost photo={PNG} mood="lobby" />));
    return root;
  }

  it(`cycles to the next line every ${SANTA_LINE_MS / 1000}s`, () => {
    vi.useFakeTimers();
    const root = mount(false);
    expect(dom.container.textContent).toBe(SANTA_LINES.lobby[0]);
    act(() => vi.advanceTimersByTime(SANTA_LINE_MS));
    expect(dom.container.textContent).toBe(SANTA_LINES.lobby[1]);
    act(() => vi.advanceTimersByTime(SANTA_LINE_MS * (SANTA_LINES.lobby.length - 1)));
    expect(dom.container.textContent).toBe(SANTA_LINES.lobby[0]);
    act(() => root.unmount());
  });

  it('keeps the first line, without motion, under prefers-reduced-motion', () => {
    vi.useFakeTimers();
    const root = mount(true);
    act(() => vi.advanceTimersByTime(SANTA_LINE_MS * 3));
    expect(dom.container.textContent).toBe(SANTA_LINES.lobby[0]);
    act(() => root.unmount());
    delete (dom.window as unknown as { matchMedia?: unknown }).matchMedia;
  });
});

// ---------------------------------------------------------------------------
// Where Santa appears
// ---------------------------------------------------------------------------

const santa: SantaPhoto = { dataUrl: PNG, adjust: { zoom: 1.2, offsetY: 5, glasses: false } };
const entry = (i: number, score: number, rank: number): LeaderboardEntry => ({
  playerId: `p${i}`,
  nickname: `Player ${i}`,
  score,
  rank,
  previousRank: rank,
  lastPoints: 0,
  streak: 0,
});

describe('Santa on the projector screens', () => {
  const banner = (santaPhoto?: SantaPhoto | null) =>
    renderToString(
      <JoinBanner pin="482913" joinUrl="http://rally.test/join/482913" qrSrc="/api/sessions/s1/qr.svg" quizTitle="Xmas" playerCount={4} santaPhoto={santaPhoto} />,
    );

  it('lobby banner: the cartoon Santa by default, the host-as-Santa with a photo; PIN, address and QR are untouched', () => {
    const plain = banner();
    expect(plain).not.toContain('festive-twinkle');
    expect(plain).toContain('data-santa-face="cartoon"');
    expect(plain).toContain('data-santa-expression="wink"');
    expect(plain).toContain(SANTA_LINES.lobby[0]);
    expect(plain).not.toContain('Your host as Santa');

    const html = banner(santa);
    expect(html).not.toContain('festive-twinkle');
    expect(html).toContain('data-santa-face="photo"');
    expect(html).not.toContain('data-santa-face="cartoon"');
    expect(html).toContain('alt="Your host as Santa"');
    expect(html).toContain(SANTA_LINES.lobby[0]);
    expect(html).toContain('scoreboard text-pin text-flare'); // PIN keeps its size
    expect(html).toContain('h-[clamp(11rem,8rem+10vw,20rem)] w-[clamp(11rem,8rem+10vw,20rem)]'); // QR keeps its size
    expect(html).toContain('rally.test/join');

    const tampered = banner({ ...santa, dataUrl: 'https://example.com/x.jpg' });
    expect(tampered).toContain('data-santa-face="cartoon"');
    expect(tampered).not.toContain('example.com/x.jpg');
  });

  it('podium: the laughing cartoon Santa by default, the host-as-Santa with a photo; no bubble at phone size', () => {
    const entries = [entry(1, 900, 1), entry(2, 800, 2), entry(3, 700, 3)];
    const plain = renderToString(<Podium entries={entries} />);
    expect(plain).not.toContain('festive-twinkle');
    expect(plain).toContain('data-santa-face="cartoon"');
    expect(plain).toContain('data-santa-expression="laugh"');
    expect(plain).toContain(SANTA_LINES.podium[0]);
    expect(plain).toContain('container-type:size');
    expect(renderToString(<Podium entries={entries} mascot={false} />)).not.toContain('data-santa-avatar');

    const html = renderToString(<Podium entries={entries} santaPhoto={santa} />);
    expect(html).not.toContain('festive-twinkle');
    expect(html).toContain('data-santa-face="photo"');
    expect(html).toContain(SANTA_LINES.podium[0]);
    expect(html).toContain('Player 1');
    expect(html).toContain('container-type:size');
    expect(renderToString(<Podium entries={entries} mascot={false} santaPhoto={santa} />)).toContain('data-santa-face="photo"');

    const phone = renderToString(<Podium entries={entries} santaPhoto={santa} size="phone" />);
    expect(phone).not.toContain('data-santa-bubble');
    expect(renderToString(<Podium entries={entries} size="phone" />)).not.toContain('data-santa-bubble');
  });
});

// ---------------------------------------------------------------------------
// Host controls: the Santa mode button + dialog
// ---------------------------------------------------------------------------

function hostView(extra: Partial<HostView> = {}): HostView {
  return {
    role: 'host',
    theme: 'christmas',
    cast: [...DEFAULT_CAST],
    sessionId: 's1',
    pin: '482913',
    joinUrl: 'http://rally.test/join/482913',
    quizTitle: 'Xmas',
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

describe('Santa mode controls', () => {
  it('the presenter bar has a "Santa mode" button that opens a dialog (closed by default)', () => {
    const view = hostView();
    const noop = () => {};
    const html = render(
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
        collapsed={false}
        onCollapsedChange={noop}
        fullscreen={{ supported: false, active: false, toggle: noop }}
      />,
    );
    expect(html).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*>.*Santa mode/);
    expect(html).not.toContain('role="dialog"');
    expect(renderToString(<SantaModeDialog open={false} onClose={() => {}} />)).toBe('');
  });

  it('dialog body without a photo: cartoon Santa preview, picker (image/*), privacy line, no Remove button', () => {
    const html = renderToString(<SantaModeFields photo={null} onPick={() => {}} onAdjust={() => {}} onRemove={() => {}} />);
    expect(html).toContain('data-santa-face="cartoon"');
    expect(html).toContain('our cartoon Santa is hosting');
    expect(html).toContain('type="file"');
    expect(html).toContain('accept="image/*"');
    expect(html).toContain('Choose a photo');
    expect(html).toContain(SANTA_PRIVACY_LINE);
    expect(SANTA_PRIVACY_LINE).toBe('Stays on this device only — never uploaded.');
    expect(html).not.toContain('Remove photo');
    expect(html).not.toContain('type="range"');
  });

  it('dialog body with a photo: live preview, labelled sliders, spectacles switch, Remove photo, inline error', () => {
    const html = renderToString(
      <SantaModeFields
        photo={{ dataUrl: PNG, adjust: { zoom: 1.4, offsetY: -10, glasses: true } }}
        error="That photo is over 10 MB."
        onPick={() => {}}
        onAdjust={() => {}}
        onRemove={() => {}}
      />,
    );
    expect(html).toContain('alt="Preview of your photo as Santa"');
    expect(html).toContain('Remove photo');
    expect(html).toContain('Choose a different photo');
    expect(html).toMatch(/<label for="([^"]+)"[^>]*>Zoom<\/label>.*<input id="\1" type="range" min="1" max="2" step="0.05"[^>]*aria-valuetext="140%"[^>]*value="1.4"/);
    expect(html).toMatch(/<label for="([^"]+)"[^>]*>Move face up \/ down<\/label>.*<input id="\1" type="range" min="-30" max="30"[^>]*aria-valuetext="Up 10%"[^>]*value="-10"/);
    expect(html).toMatch(/role="switch" aria-checked="true"/);
    expect(html).toContain('Tiny spectacles');
    expect(html).toMatch(/role="alert"[^>]*>.*That photo is over 10 MB\./);
    expect(html).toContain(SANTA_PRIVACY_LINE);
  });
});

// ---------------------------------------------------------------------------
// Classic theme: no Santa anywhere, and the saved photo is left alone
// ---------------------------------------------------------------------------

describe('Santa in the classic theme', () => {
  const barProps = (collapsed: boolean) => {
    const view = hostView({ theme: 'classic' });
    const noop = () => {};
    return {
      view,
      status: 'online' as const,
      primary: hostPrimaryAction(view),
      pending: null,
      onAction: noop,
      onPrimary: noop,
      onRequestEndGame: noop,
      onRequestFinishEarly: noop,
      onToggleLock: noop,
      lockPending: false,
      onOpenRoster: noop,
      onCopyJoinLink: noop,
      collapsed,
      onCollapsedChange: noop,
      fullscreen: { supported: false, active: false, toggle: noop },
    };
  };

  it('no Santa mode button or dialog, and the saved photo stays in localStorage untouched', () => {
    storeSantaPhoto(PNG, { zoom: 1.3 });
    setTheme('classic');
    for (const collapsed of [false, true]) {
      const html = render(<HostControlBar {...barProps(collapsed)} />);
      expect(html).not.toMatch(/santa/i);
      expect(html).not.toContain('aria-haspopup="dialog"');
    }
    expect(store.getItem(SANTA_PHOTO_KEY)).toBe(PNG);
    expect(loadSantaAdjust()).toEqual({ zoom: 1.3, offsetY: 0, glasses: false });

    // Back in a Christmas game: the button returns and the same photo is still there for it.
    setTheme('christmas');
    expect(render(<HostControlBar {...barProps(false)} />)).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*>.*Santa mode/);
    expect(loadSantaPhoto()).toEqual({ dataUrl: PNG, adjust: { zoom: 1.3, offsetY: 0, glasses: false } });
  });

  it('lobby banner, podium and home page show no Santa (cartoon or photo) in classic', () => {
    setTheme('classic');
    const photo = santa;
    const banner = renderToString(<JoinBanner pin="482913" joinUrl="http://rally.test/join/482913" playerCount={2} santaPhoto={photo} />);
    const podium = renderToString(<Podium entries={[entry(1, 900, 1), entry(2, 800, 2)]} santaPhoto={photo} />);
    const home = render(
      <AuthProvider>
        <HomePage />
      </AuthProvider>,
    );
    for (const html of [banner, podium, home]) {
      expect(html).not.toContain('data-santa');
      expect(html).not.toContain(PNG);
      expect(html).not.toContain('festive-');
    }
  });

  it('a mounted lobby banner switches live when the applied theme changes (e.g. joining a classic game)', () => {
    Object.assign(dom.window, {
      setInterval: (fn: () => void, ms: number) => globalThis.setInterval(fn, ms),
      clearInterval: (id: ReturnType<typeof setInterval>) => globalThis.clearInterval(id),
      matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    });
    const root = createRoot(dom.container as unknown as Element);
    act(() => root.render(<JoinBanner pin="482913" joinUrl="http://rally.test/join/482913" playerCount={3} />));
    expect(dom.container.textContent).toContain(SANTA_LINES.lobby[0]);
    expect(dom.container.textContent).toContain('3 players joined');

    act(() => setTheme('classic'));
    expect(dom.container.textContent).not.toContain(SANTA_LINES.lobby[0]);
    expect(dom.container.textContent).toContain('3 players joined');

    act(() => setTheme('christmas'));
    expect(dom.container.textContent).toContain(SANTA_LINES.lobby[0]);
    act(() => root.unmount());
    delete (dom.window as unknown as { matchMedia?: unknown }).matchMedia;
  });
});
