/**
 * Route-level error screen (the root route's errorElement): a friendly page instead of
 * React Router's developer screen, with no stack trace.
 *
 * After a redeploy, tabs opened earlier still reference the old hashed chunks, so the next
 * lazy route fails to load ("Failed to fetch dynamically imported module"). That case
 * reloads the page once on its own (guarded in sessionStorage so it can't loop) and
 * otherwise offers "Reload" for the new version.
 */
import { useEffect } from 'react';
import { isRouteErrorResponse, useRouteError } from 'react-router';
import { Button } from './Button.tsx';
import { IconAlert, IconRefresh } from './icons.tsx';
import { Logo } from './Logo.tsx';

const CHUNK_ERROR_RE =
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|Loading (CSS )?chunk [\w-]+ failed|is not a valid JavaScript MIME type|Expected a JavaScript.*module script/i;
const RELOAD_KEY = 'rally:chunkReloadAt';
/** Don't auto-reload again within this window (the reload itself didn't help). */
const RELOAD_GUARD_MS = 60_000;

/** True when the error means a code chunk could not be loaded (typically: the app was updated). */
export function isChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : typeof error === 'string' ? error : '';
  return CHUNK_ERROR_RE.test(message);
}

/** Reload once per RELOAD_GUARD_MS; returns false if we already tried recently. */
export function reloadOnceForNewVersion(storage: Pick<Storage, 'getItem' | 'setItem'> | null, reload: () => void, now = Date.now()): boolean {
  try {
    const last = Number(storage?.getItem(RELOAD_KEY) ?? 0);
    if (last && now - last < RELOAD_GUARD_MS) return false;
    storage?.setItem(RELOAD_KEY, String(now));
  } catch {
    return false; // no storage: don't risk a reload loop
  }
  reload();
  return true;
}

function safeSessionStorage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function RouteError() {
  const error = useRouteError();
  const chunk = isChunkLoadError(error);

  useEffect(() => {
    if (chunk) reloadOnceForNewVersion(safeSessionStorage(), () => window.location.reload());
    else console.error('Route error', error);
  }, [chunk, error]);

  useEffect(() => {
    document.title = chunk ? 'Update available — Rally' : 'Something went wrong — Rally';
  }, [chunk]);

  const notFound = isRouteErrorResponse(error) && error.status === 404;
  const title = chunk ? 'A new version of Rally is available' : notFound ? 'We couldn’t find that page' : 'Something went wrong';
  const message = chunk
    ? 'Rally was updated while this page was open. Reload to get the latest version — your saved work is safe.'
    : notFound
      ? 'The link may be mistyped or out of date.'
      : 'This page hit an unexpected problem. Reloading usually fixes it. If it keeps happening, go back to the home page and try again.';

  return (
    <div className="flex min-h-dvh flex-col bg-paper text-ink">
      <header className="mx-auto w-full max-w-5xl px-5 pt-5 sm:px-8 sm:pt-7">
        <Logo size="md" />
      </header>
      <main id="main" tabIndex={-1} className="mx-auto flex w-full max-w-xl flex-1 flex-col items-center justify-center gap-5 px-5 py-16 text-center outline-none">
        <span className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-bad-soft text-bad">
          <IconAlert size={28} />
        </span>
        <h1 className="text-[2rem] font-bold leading-tight">{title}</h1>
        <p role="alert" className="text-base text-ink-muted">
          {message}
        </p>
        <div className="mt-2 flex flex-wrap justify-center gap-3">
          <Button variant="primary" size="lg" icon={<IconRefresh size={18} />} onClick={() => window.location.reload()}>
            Reload
          </Button>
          <Button variant="secondary" size="lg" href="/">
            Go to the home page
          </Button>
        </div>
      </main>
    </div>
  );
}
