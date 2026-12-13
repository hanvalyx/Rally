/**
 * Small hooks shared by the live-game pages.
 *   useFullscreen()        — toggle browser full screen for projector views
 *   usePrimaryShortcut()   — Space / Enter triggers the host's primary action
 *   useDocumentTitle()     — keeps <title> in sync with the game
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { msSinceDialogClosed } from '../../../ui/Dialog.tsx';

// ---------------------------------------------------------------------------
// Full screen
// ---------------------------------------------------------------------------

export interface FullscreenState {
  supported: boolean;
  active: boolean;
  toggle(): void;
}

export function useFullscreen(): FullscreenState {
  const supported = typeof document !== 'undefined' && !!document.documentElement.requestFullscreen && document.fullscreenEnabled !== false;
  const [active, setActive] = useState(() => typeof document !== 'undefined' && !!document.fullscreenElement);

  useEffect(() => {
    const onChange = () => setActive(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const toggle = useCallback(() => {
    if (!supported) return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void document.documentElement.requestFullscreen().catch(() => undefined);
  }, [supported]);

  return { supported, active, toggle };
}

// ---------------------------------------------------------------------------
// Primary-action keyboard shortcut
// ---------------------------------------------------------------------------

/** Put on the stage container (focusable, e.g. <main tabIndex={-1}>) so the shortcut works while it has focus. */
export const SHORTCUT_SCOPE_ATTR = 'data-shortcut-scope';
/** Ignore the shortcut this long after a dialog closed (a key meant for the dialog must not advance the game). */
const AFTER_DIALOG_MS = 500;
/** Minimum gap between two triggers (a quick double press must not skip a phase). */
const MIN_INTERVAL_MS = 700;

/** True when focus is "nowhere in particular": the page itself or the stage container. */
export function isShortcutTarget(target: EventTarget | null): boolean {
  if (!target) return true;
  if (target === document.body || target === document.documentElement || target === document) return true;
  const el = target as Partial<Element>;
  return typeof el.hasAttribute === 'function' && el.hasAttribute(SHORTCUT_SCOPE_ATTR);
}

/**
 * Calls `onTrigger` when Space or Enter is pressed while focus is on the page itself or the
 * stage container (anywhere else those keys belong to the focused element), no modal is open
 * (the app root is `inert` while a Dialog is shown) or just closed, no modifier is held, the
 * key is not auto-repeating, and the previous trigger was not a moment ago.
 */
export function usePrimaryShortcut(onTrigger: (() => void) | null): void {
  const ref = useRef(onTrigger);
  useEffect(() => {
    ref.current = onTrigger;
  });

  useEffect(() => {
    let lastFired = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== ' ' && e.key !== 'Enter') return;
      if (e.defaultPrevented || e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (!ref.current) return;
      if (document.getElementById('root')?.hasAttribute('inert')) return;
      if (!isShortcutTarget(e.target)) return;
      e.preventDefault(); // stop Space from scrolling the page
      const now = Date.now();
      if (msSinceDialogClosed() < AFTER_DIALOG_MS || now - lastFired < MIN_INTERVAL_MS) return;
      lastFired = now;
      ref.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

// ---------------------------------------------------------------------------
// Document title
// ---------------------------------------------------------------------------

export function useDocumentTitle(title: string): void {
  useEffect(() => {
    const previous = document.title;
    document.title = title;
    return () => {
      document.title = previous;
    };
  }, [title]);
}
