/**
 * Visual theme for the whole client: 'classic' (Rally's original look) or 'christmas'.
 * Types, labels and the seasonal rule live in shared/theme.ts; the tokens in styles.css.
 *
 * Where the applied theme comes from:
 *  1. A live-game page (host, /display, /join once the game is known) calls useGameTheme(view.theme),
 *     so everyone in a game sees the look the host launched it with. Overrides form a stack: the
 *     latest mounted one wins, unmounting restores the one below (or the viewer's theme).
 *  2. Otherwise the viewer's preference: localStorage 'rally:theme' (auto | classic | christmas),
 *     else the server default (GET /api/config → defaultTheme, env DEFAULT_THEME, 'auto' if the
 *     request fails). 'auto' follows the season on the viewer's own date (resolveTheme()).
 *
 * The applied theme is written to <html data-theme="…"> (styles.css re-values every token under
 * [data-theme="christmas"]), and the favicon and the theme-color meta follow it. main.tsx calls
 * initTheme() before the first render (the CSP forbids inline scripts, so that is the earliest
 * point); the last known server default is remembered in localStorage so a site whose default is
 * not 'auto' doesn't flash the other look on every load. Preference changes in another tab arrive
 * through the 'storage' event.
 *
 * The state is a small module-level store, so useTheme() / useGameTheme() also work outside
 * <ThemeProvider> (e.g. components rendered on their own in tests). The provider adds the side
 * effects: loading the server default and listening for other tabs / a new day.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useSyncExternalStore, type ChangeEvent, type JSX, type ReactNode } from 'react';
import type { PublicConfig } from '../../../shared/types.ts';
import {
  isThemeName,
  isThemePreference,
  resolveTheme,
  THEME_LABELS,
  THEME_PREFERENCES,
  type ThemeName,
  type ThemePreference,
} from '../../../shared/theme.ts';
import { cx } from '../ui/cx.ts';
import { IconChevronDown } from '../ui/icons.tsx';
import { apiGet } from './api.ts';

/** localStorage key of the viewer's preference. */
export const THEME_STORAGE_KEY = 'rally:theme';
/** localStorage key caching the server's default (avoids a flash before GET /api/config answers). */
export const THEME_SERVER_DEFAULT_KEY = 'rally:themeServerDefault';

/** Favicon per theme (client/public). */
export const THEME_FAVICONS: Record<ThemeName, string> = {
  classic: '/favicon.svg',
  christmas: '/favicon-christmas.svg',
};

/** Browser UI colour per theme: each theme's stage-900 (keep in sync with styles.css). */
export const THEME_COLORS: Record<ThemeName, string> = {
  classic: '#0f1229',
  christmas: '#072318',
};

export interface ThemeApi {
  /** What is applied right now (the game's theme while a game page overrides it). */
  theme: ThemeName;
  /** The viewer's preference: the saved one, else the server default. */
  preference: ThemePreference;
  /** Save a preference for this browser (all tabs follow). */
  setPreference(p: ThemePreference): void;
  /** The site default used when nothing is saved. */
  serverDefault: ThemePreference;
}

export interface ThemeSnapshot {
  /** Applied theme. */
  theme: ThemeName;
  /** Saved preference (null = nothing saved). */
  stored: ThemePreference | null;
  serverDefault: ThemePreference;
  /** The viewer's theme: (stored ?? serverDefault) resolved for today. */
  resolved: ThemeName;
  /** The game theme on top of the override stack, if any. */
  override: ThemeName | null;
}

// ---------------------------------------------------------------------------
// Storage (every access guarded: blocked storage, private mode, no window in node)
// ---------------------------------------------------------------------------

function getStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

function readPreference(key: string): ThemePreference | null {
  try {
    const value = getStorage()?.getItem(key);
    return isThemePreference(value) ? value : null;
  } catch {
    return null;
  }
}

function writePreference(key: string, value: ThemePreference): void {
  try {
    getStorage()?.setItem(key, value);
  } catch {
    /* storage full or blocked: the choice still applies for this page */
  }
}

// ---------------------------------------------------------------------------
// Document side effects
// ---------------------------------------------------------------------------

/** Writes data-theme on <html> and switches the favicon and theme-color meta. Safe without a DOM. */
export function applyThemeToDocument(theme: ThemeName): void {
  if (typeof document === 'undefined' || !document) return;
  const root = document.documentElement;
  if (root && typeof root.setAttribute === 'function' && root.getAttribute?.('data-theme') !== theme) {
    root.setAttribute('data-theme', theme);
  }
  if (typeof document.querySelector !== 'function') return;
  const icon = document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
  if (icon && icon.getAttribute('href') !== THEME_FAVICONS[theme]) icon.setAttribute('href', THEME_FAVICONS[theme]);
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta && meta.getAttribute('content') !== THEME_COLORS[theme]) meta.setAttribute('content', THEME_COLORS[theme]);
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

interface OverrideEntry {
  theme: ThemeName;
}

let overrides: OverrideEntry[] = [];
const listeners = new Set<() => void>();
let snapshot: ThemeSnapshot = compute(readPreference(THEME_STORAGE_KEY), readPreference(THEME_SERVER_DEFAULT_KEY) ?? 'auto');

function compute(stored: ThemePreference | null, serverDefault: ThemePreference): ThemeSnapshot {
  const resolved = resolveTheme(stored ?? serverDefault);
  const override = overrides.length > 0 ? overrides[overrides.length - 1].theme : null;
  return { theme: override ?? resolved, stored, serverDefault, resolved, override };
}

function update(stored: ThemePreference | null = snapshot.stored, serverDefault: ThemePreference = snapshot.serverDefault): void {
  const next = compute(stored, serverDefault);
  const prev = snapshot;
  if (
    next.theme === prev.theme &&
    next.stored === prev.stored &&
    next.serverDefault === prev.serverDefault &&
    next.resolved === prev.resolved &&
    next.override === prev.override
  ) {
    return;
  }
  snapshot = next;
  if (next.theme !== prev.theme) applyThemeToDocument(next.theme);
  for (const listener of [...listeners]) listener();
}

export function getThemeSnapshot(): ThemeSnapshot {
  return snapshot;
}

export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Saves the viewer's preference (invalid values are ignored). */
export function setThemePreference(pref: ThemePreference): void {
  if (!isThemePreference(pref)) return;
  writePreference(THEME_STORAGE_KEY, pref);
  update(pref);
}

/** Records the server's default (and remembers it for the next page load). */
export function setServerDefaultTheme(pref: ThemePreference): void {
  if (!isThemePreference(pref)) return;
  writePreference(THEME_SERVER_DEFAULT_KEY, pref);
  update(snapshot.stored, pref);
}

/** Re-reads the saved preference (another tab changed it) and re-resolves 'auto' for today's date. */
export function refreshTheme(): void {
  update(readPreference(THEME_STORAGE_KEY));
}

/**
 * Puts a game theme on top of the override stack and applies it immediately. Returns the function
 * that removes exactly this entry (idempotent), restoring whatever is below it.
 */
export function pushThemeOverride(theme: ThemeName): () => void {
  if (!isThemeName(theme)) return () => {};
  const entry: OverrideEntry = { theme };
  overrides = [...overrides, entry];
  update();
  return () => {
    if (!overrides.includes(entry)) return;
    overrides = overrides.filter((e) => e !== entry);
    update();
  };
}

/**
 * Call once before the first render (main.tsx): reads the saved preference and applies the theme
 * to <html>, the favicon and the theme-color meta, so the first paint already has the right look.
 */
export function initTheme(): ThemeName {
  refreshTheme();
  applyThemeToDocument(snapshot.theme);
  return snapshot.theme;
}

// ---------------------------------------------------------------------------
// Server default (GET /api/config), fetched once per page load
// ---------------------------------------------------------------------------

let serverDefaultRequest: Promise<ThemePreference> | null = null;

/**
 * The server's default preference. Cached per page load; a failed request resolves to the last
 * known default ('auto' when nothing is known) and is retried on the next call.
 */
export function loadServerDefaultTheme(): Promise<ThemePreference> {
  serverDefaultRequest ??= apiGet<PublicConfig>('/api/config').then(
    (config) => {
      const pref = config && isThemePreference(config.defaultTheme) ? config.defaultTheme : 'auto';
      setServerDefaultTheme(pref);
      return pref;
    },
    () => {
      serverDefaultRequest = null;
      return snapshot.serverDefault;
    },
  );
  return serverDefaultRequest;
}

// ---------------------------------------------------------------------------
// React API
// ---------------------------------------------------------------------------

/** Applies the theme to the document and keeps it in sync (server default, other tabs, a new day). */
export function ThemeProvider({ children }: { children: ReactNode }): JSX.Element {
  useLayoutEffect(() => {
    applyThemeToDocument(snapshot.theme);
  }, []);

  useEffect(() => {
    void loadServerDefaultTheme();
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === THEME_STORAGE_KEY) refreshTheme();
    };
    // 'auto' depends on the date: re-resolve when the tab comes back (e.g. the next morning).
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshTheme();
    };
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  return <>{children}</>;
}

/** The applied theme and the viewer's preference. Works with or without <ThemeProvider>. */
export function useTheme(): ThemeApi {
  const s = useSyncExternalStore(subscribeTheme, getThemeSnapshot, getThemeSnapshot);
  return useMemo(
    () => ({ theme: s.theme, preference: s.stored ?? s.serverDefault, setPreference: setThemePreference, serverDefault: s.serverDefault }),
    [s],
  );
}

/**
 * Live-game pages: show this game's theme while mounted (null/undefined = no override, e.g. while
 * the game is still loading). Applied in a layout effect, so it lands before the next paint.
 */
export function useGameTheme(theme: ThemeName | null | undefined): void {
  const value = isThemeName(theme) ? theme : null;
  useLayoutEffect(() => {
    if (!value) return undefined;
    return pushThemeOverride(value);
  }, [value]);
}

// ---------------------------------------------------------------------------
// ThemeSwitcher
// ---------------------------------------------------------------------------

/** Short option labels (the control is compact); the description spells out what Automatic does. */
const OPTION_LABELS: Record<ThemePreference, string> = {
  auto: 'Automatic',
  classic: THEME_LABELS.classic,
  christmas: THEME_LABELS.christmas,
};

function IconPalette({ size = 18, className }: { size?: number; className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      <path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.8-.8 1.8-1.8 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-1 .8-1.8 1.8-1.8H17a4 4 0 0 0 4-4c0-4.4-4-8-9-8z" />
      <circle cx="7.5" cy="11.5" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="9.5" cy="7.5" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="14.5" cy="7.5" r="1.1" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** What the switcher's description says (read by screen readers after the name and value). */
export function describeThemeChoice(preference: ThemePreference, applied: ThemeName): string {
  const viewer = resolveTheme(preference);
  const parts: string[] = [];
  if (preference === 'auto') {
    parts.push(`Automatic follows the season: Christmas from 1 December to 6 January, Classic the rest of the year (now ${THEME_LABELS[viewer]}).`);
  }
  if (applied !== viewer) parts.push(`This game uses the ${THEME_LABELS[applied]} look chosen by the host.`);
  return parts.join(' ');
}

/**
 * Compact, labelled theme picker (Automatic / Classic / Christmas): a native <select>, so it is
 * keyboard- and screen-reader-friendly everywhere and opens the system picker on phones. Styled
 * like the kit's form controls; adapts inside `.stage` automatically. `tone` forces a surface:
 * 'stage' for dark backdrops outside a .stage, 'light' for a light panel inside one.
 */
export function ThemeSwitcher({ className, tone }: { className?: string; tone?: 'light' | 'stage' }): JSX.Element {
  const { theme, preference, setPreference } = useTheme();
  const id = `theme-${useId()}`;
  const descId = `${id}-desc`;
  const description = describeThemeChoice(preference, theme);

  function onChange(e: ChangeEvent<HTMLSelectElement>) {
    const next = e.target.value;
    if (isThemePreference(next)) setPreference(next);
  }

  return (
    <div className={cx('relative inline-flex shrink-0 items-center', tone === 'stage' && 'stage', tone === 'light' && 'on-light', className)}>
      <label htmlFor={id} className="sr-only">
        Theme
      </label>
      <IconPalette size={18} className="pointer-events-none absolute left-3 text-ink-muted stage:text-stage-200" />
      <select
        id={id}
        value={preference}
        onChange={onChange}
        aria-describedby={description ? descId : undefined}
        title={`Theme: ${THEME_LABELS[preference]}`}
        data-theme-switcher=""
        className={cx(
          'h-11 appearance-none rounded-control border-2 border-line-strong bg-surface pl-9 pr-8 text-sm font-semibold text-ink',
          'transition-colors hover:border-stage-400 focus:border-ink focus-visible:outline-offset-1',
          'stage:border-stage-500 stage:bg-stage-800 stage:text-white stage:hover:border-stage-300 stage:focus:border-flare',
        )}
      >
        {THEME_PREFERENCES.map((p) => (
          <option key={p} value={p}>
            {OPTION_LABELS[p]}
          </option>
        ))}
      </select>
      <IconChevronDown size={16} className="pointer-events-none absolute right-2.5 text-ink-muted stage:text-stage-200" />
      {description ? (
        <span id={descId} className="sr-only">
          {description}
        </span>
      ) : null}
    </div>
  );
}
