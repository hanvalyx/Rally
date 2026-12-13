/**
 * Rally logo: a three-step podium with a winner's spark, set in a rounded tile,
 * plus the "Rally" wordmark in condensed Bricolage. Ink tile on light surfaces,
 * flare tile on stage surfaces (switches automatically via the `stage:` variant).
 */
import { Link } from 'react-router';
import { APP_NAME } from '../../../shared/constants.ts';
import { cx } from './cx.ts';

export type LogoSize = 'sm' | 'md' | 'lg' | 'xl';

const MARK: Record<LogoSize, number> = { sm: 28, md: 34, lg: 44, xl: 64 };
const WORD: Record<LogoSize, string> = {
  sm: 'text-lg',
  md: 'text-[1.4rem]',
  lg: 'text-[1.85rem]',
  xl: 'text-[2.75rem]',
};

export interface LogoMarkProps {
  size?: number;
  className?: string;
}

/** The mark alone (decorative). */
export function LogoMark({ size = 34, className }: LogoMarkProps) {
  return (
    <svg viewBox="0 0 40 40" width={size} height={size} aria-hidden="true" focusable="false" className={cx('shrink-0', className)}>
      <rect width="40" height="40" rx="11" className="fill-ink stage:fill-flare" />
      <g className="fill-flare stage:fill-ink">
        <rect x="7.5" y="20" width="7.5" height="12.5" rx="1.6" />
        <rect x="16.25" y="13" width="7.5" height="19.5" rx="1.6" />
        <rect x="25" y="24" width="7.5" height="8.5" rx="1.6" />
        <path d="M20 3.6l1.15 3.1 3.1 1.15-3.1 1.15L20 12.1l-1.15-3.1-3.1-1.15 3.1-1.15z" />
      </g>
    </svg>
  );
}

export interface LogoProps {
  size?: LogoSize;
  /** Show the "Rally" wordmark next to the mark (default true). */
  showWordmark?: boolean;
  /** Wrap in a router Link to this path (e.g. "/" or "/dashboard"). */
  to?: string;
  /** Accessible name of the link (default "Rally home"). */
  linkLabel?: string;
  className?: string;
}

export function Logo({ size = 'md', showWordmark = true, to, linkLabel = `${APP_NAME} home`, className }: LogoProps) {
  const content = (
    <>
      <LogoMark size={MARK[size]} />
      {showWordmark ? (
        <span className={cx('type-display font-extrabold leading-none text-ink stage:text-white', WORD[size])}>{APP_NAME}</span>
      ) : null}
    </>
  );
  const classes = cx('inline-flex items-center gap-2.5', className);
  if (to) {
    return (
      <Link to={to} className={cx(classes, 'min-h-12 rounded-control')} aria-label={linkLabel}>
        {content}
      </Link>
    );
  }
  return (
    <span className={classes} role={showWordmark ? undefined : 'img'} aria-label={showWordmark ? undefined : APP_NAME}>
      {content}
    </span>
  );
}
