/**
 * Full-page loading state. Used as the Suspense / RequireAuth fallback for every
 * route, so it picks the stage look on player/host/projector routes to avoid a
 * light flash before a dark screen. Pass `tone` to override.
 */
import { cx } from './cx.ts';
import { LogoMark } from './Logo.tsx';
import { Spinner } from './Spinner.tsx';

const STAGE_ROUTES = /^\/($|join(\/|$)|display\/|host\/)/;

function guessTone(): 'light' | 'stage' {
  if (typeof window === 'undefined') return 'light';
  return STAGE_ROUTES.test(window.location.pathname) ? 'stage' : 'light';
}

export interface PageLoaderProps {
  /** Screen-reader + visible label (default "Loading…"). */
  label?: string;
  /** Force a surface; defaults to a guess from the current URL. */
  tone?: 'light' | 'stage';
}

export function PageLoader({ label = 'Loading…', tone }: PageLoaderProps = {}) {
  const resolved = tone ?? guessTone();
  return (
    <div
      role="status"
      aria-live="polite"
      className={cx(
        'grid min-h-dvh place-items-center',
        resolved === 'stage' ? 'stage stage-bg text-stage-200' : 'bg-paper text-ink-muted',
      )}
    >
      <div className="flex flex-col items-center gap-4 motion-safe:animate-fade-in">
        <LogoMark size={48} />
        <span className="inline-flex items-center gap-2 text-sm font-medium">
          <Spinner size={16} />
          {label}
        </span>
      </div>
    </div>
  );
}
