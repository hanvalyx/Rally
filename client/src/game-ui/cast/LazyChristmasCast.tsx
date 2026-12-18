/**
 * The Christmas cast artwork, loaded on demand. The game screens (join page, phone lobby, projector
 * lobby) show the cast only in the Christmas theme, so they render this wrapper behind their theme
 * check: Classic players and hosts never download the artwork chunk (./ChristmasCast.tsx + cast.css).
 *
 * Renders nothing until the chunk has arrived (callers reserve the space with fixed-height boxes, so
 * nothing shifts when it appears), then the real <ChristmasCast> with the same props. Once loaded it
 * renders synchronously everywhere, which is also how tests (and server renders) use it: await
 * loadChristmasCast() first.
 */
import { useEffect, useState } from 'react';
import type { ChristmasCastProps } from './ChristmasCast.tsx';

type CastModule = typeof import('./ChristmasCast.tsx');

let loaded: CastModule | null = null;
let pending: Promise<CastModule> | null = null;

/** Start (or join) loading the artwork chunk; resolves when <LazyChristmasCast> can render it. */
export function loadChristmasCast(): Promise<CastModule> {
  pending ??= import('./ChristmasCast.tsx').then(
    (mod) => {
      loaded = mod;
      return mod;
    },
    (err: unknown) => {
      pending = null; // a failed chunk load (flaky venue Wi-Fi) is retried by the next mount
      throw err;
    },
  );
  return pending;
}

/**
 * How long the cast keeps moving next to a form or a waiting message before it settles into its still
 * pose (drawn to look good on its own), so the loops never run on endlessly beside content people are
 * reading or typing into (WCAG 2.2.2). Reduced motion stops it from the start (cast.css).
 */
export const CAST_MOTION_MS = 30_000;

/**
 * True for `ms` after mount, then false. A new `resetKey` (e.g. the host's faces arriving once the PIN
 * is known) starts another window.
 */
export function useCastMotionWindow(resetKey = '', ms: number = CAST_MOTION_MS): boolean {
  // `settled` names the key whose window has run out; any other key is still moving.
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(resetKey), ms);
    return () => clearTimeout(timer);
  }, [resetKey, ms]);
  return settled !== resetKey;
}

export function LazyChristmasCast(props: ChristmasCastProps) {
  const [mod, setMod] = useState<CastModule | null>(loaded);
  useEffect(() => {
    if (mod) return;
    let live = true;
    loadChristmasCast().then(
      (m) => {
        if (live) setMod(m);
      },
      () => undefined, // decorative: without the chunk the screen simply has no characters
    );
    return () => {
      live = false;
    };
  }, [mod]);
  if (!mod) return null;
  const Cast = mod.ChristmasCast;
  return <Cast {...props} />;
}
