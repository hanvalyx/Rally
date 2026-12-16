/**
 * Rally logo: a three-step podium set in a rounded tile, plus the "Rally" wordmark in the
 * display face. Classic theme: a winner's spark above the top step (the original mark).
 * Christmas theme (useTheme().theme): the winning step wears a little Santa hat instead.
 * Ink tile on light surfaces, flare tile on stage surfaces (switches automatically via the
 * `stage:` variant).
 */
import { Link } from 'react-router';
import { APP_NAME } from '../../../shared/constants.ts';
import type { ThemeName } from '../../../shared/theme.ts';
import { useTheme } from '../lib/theme.tsx';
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
  /** Force a theme's mark (default: the current theme from useTheme()). */
  theme?: ThemeName;
}

/** The mark alone (decorative). */
export function LogoMark({ size = 34, className, theme }: LogoMarkProps) {
  const current = useTheme().theme;
  const festive = (theme ?? current) === 'christmas';
  return (
    <svg viewBox="0 0 40 40" width={size} height={size} aria-hidden="true" focusable="false" className={cx('shrink-0', className)}>
      <rect width="40" height="40" rx="11" className="fill-ink stage:fill-flare" />
      <g className="fill-flare stage:fill-ink">
        <rect x="7.5" y="20" width="7.5" height="12.5" rx="1.6" />
        <rect x="16.25" y="13" width="7.5" height="19.5" rx="1.6" />
        <rect x="25" y="24" width="7.5" height="8.5" rx="1.6" />
        {/* Classic: the winner's spark above the top step. */}
        {festive ? null : <path d="M20 3.6l1.15 3.1 3.1 1.15-3.1 1.15L20 12.1l-1.15-3.1-3.1-1.15 3.1-1.15z" />}
      </g>
      {festive ? (
        /* Santa hat on the winner's step: red cone flopping right, cream brim and pompom. */
        <g className="stroke-ink" strokeWidth="0.9" strokeLinejoin="round">
          <path d="M16.3 11.6C16.6 7.4 18.9 4.5 22.6 4.1C25.2 3.8 27.3 5.1 28.4 7.3C26.9 7.1 25.6 7.9 25.2 9.4L24.6 11.6Z" fill="#e0384a" />
          <rect x="14.6" y="10.2" width="10.8" height="3.6" rx="1.8" fill="#fffdf6" />
          <circle cx="28.6" cy="7.9" r="2.1" fill="#fffdf6" />
        </g>
      ) : null}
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
