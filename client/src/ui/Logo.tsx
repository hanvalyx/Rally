/**
 * Rally logo: "Quiz Buddy", a chubby speech-bubble character with its hand up to answer, plus the
 * "Rally" wordmark in rounded Fredoka with a little letter bounce and a two-tone first letter.
 * Classic theme: an "I know!" sparkle beside the buddy. Christmas theme (useTheme().theme): the
 * buddy wears a Santa hat instead. The buddy stays spotlight-yellow on every surface: ink outline
 * and ink key shadow on light pages; on stage surfaces (the `stage:` variant) the shadow turns
 * translucent and the sparkle / first letter switch to flare.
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

/** The wordmark is set in Fredoka in both themes (loaded globally via @fontsource-variable/fredoka). */
const WORDMARK_FONT = "[font-family:'Fredoka_Variable','Fredoka',ui-rounded,system-ui,sans-serif]";
/** Per-letter bounce (cycled if APP_NAME ever changes length). */
const BOUNCE = [
  '-rotate-6',
  'translate-y-[0.05em] rotate-4',
  '-translate-y-[0.03em] -rotate-3',
  'translate-y-[0.02em] rotate-3',
  '-translate-y-[0.02em] -rotate-4',
];
/** Quiz Buddy geometry (40x40 viewBox): the chubby speech bubble (tail bottom-left) and the raised hand. */
const BODY =
  'M19.5 7C28.8 7 34.5 12.2 34.5 20C34.5 27.8 28.8 33 19.5 33C17 33 14.8 32.7 12.9 32.1C11 33.8 8.6 35.3 6.2 35.9C5.4 36.1 4.9 35.3 5.4 34.6C6.6 32.9 7.3 31 7.3 29.2C5.5 27 4.5 23.8 4.5 20C4.5 12.2 10.2 7 19.5 7Z';
const ARM = 'M30.5 15L35.1 9.3';
/** Linked logos give the buddy a small happy tilt on hover / keyboard focus. */
const WIGGLE =
  'motion-safe:transition-transform motion-safe:duration-300 motion-safe:group-hover:-rotate-6 motion-safe:group-hover:scale-105 motion-safe:group-focus-visible:-rotate-6';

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
      {/* Key shadow: ink on light pages, translucent on stage. */}
      <g className="fill-ink stage:fill-black/45 stroke-ink stage:stroke-black/45" transform="translate(0 2.2)" strokeWidth={2.4} strokeLinejoin="round" strokeLinecap="round">
        <path d={ARM} strokeWidth={9.8} />
        <path d={BODY} />
      </g>
      {/* Raised hand (outline + fill), tucked behind the body. */}
      <path className="stroke-ink" d={ARM} strokeWidth={9.8} strokeLinecap="round" fill="none" />
      <path className="stroke-flare" d={ARM} strokeWidth={5} strokeLinecap="round" fill="none" />
      {/* Body: clay shade, lit fill nudged up, ink outline. */}
      <path className="fill-flare-strong" d={BODY} />
      <path className="fill-flare" d={BODY} transform="translate(19.5 20) scale(.92) translate(-19.5 -21.4)" />
      <path className="stroke-ink" d={BODY} fill="none" strokeWidth={2.4} strokeLinejoin="round" />
      {/* Re-cover the joint so the hand grows out of the body. */}
      <path className="stroke-flare" d="M31.88 13.29L35.1 9.3" strokeWidth={5} strokeLinecap="round" fill="none" />
      {/* Gloss. */}
      <ellipse className="fill-white" cx={11.6} cy={12.6} rx={3} ry={1.5} transform="rotate(-35 11.6 12.6)" opacity={0.75} />
      {/* Face: eyes with glints, blush, open happy mouth. */}
      <g className="fill-ink">
        <ellipse cx={14.3} cy={19.3} rx={2.5} ry={3.2} />
        <ellipse cx={24.7} cy={19.3} rx={2.5} ry={3.2} />
      </g>
      <g className="fill-white">
        <circle cx={15.1} cy={18.1} r={0.95} />
        <circle cx={25.5} cy={18.1} r={0.95} />
      </g>
      <g fill="#ff94a9">
        <ellipse cx={9.7} cy={23.9} rx={2.4} ry={1.5} />
        <ellipse cx={29.3} cy={23.9} rx={2.4} ry={1.5} />
      </g>
      <path className="fill-ink stroke-ink" d="M16.9 22.9Q19.5 23.7 22.1 22.9Q21.89 26.9 19.5 26.9Q17.11 26.9 16.9 22.9Z" strokeWidth={0.8} strokeLinejoin="round" />
      <path fill="#ff94a9" d="M18 26.55Q19.5 24.6 21 26.55Q19.5 27 18 26.55Z" />
      {festive ? (
        /* Santa hat flopping left, pompom where the Classic sparkle sits. Fixed festive colours. */
        <g className="stroke-ink" strokeWidth={1.1} strokeLinejoin="round">
          <path fill="#e0384a" d="M10.6 9.2C10.9 7.4 11.6 6.1 12.6 5.3C11.1 5.4 9.6 6.1 8.5 7L6.7 4.6C9.4 1.7 13.6 0.3 18.4 0.6C22.8 0.9 25.6 3.8 26.2 8.2Z" />
          <rect fill="#fffdf6" x={8.6} y={7} width={19.4} height={4.2} rx={2.1} transform="rotate(-5 18.3 9.1)" />
          <circle fill="#fffdf6" cx={6.9} cy={6} r={2.6} />
        </g>
      ) : (
        /* Classic: the "I know!" sparkle. */
        <path className="fill-cobalt stage:fill-flare stroke-cobalt stage:stroke-flare" d="M7 0.9C7.72 3.78 7.72 3.78 10.6 4.5C7.72 5.22 7.72 5.22 7 8.1C6.28 5.22 6.28 5.22 3.4 4.5C6.28 3.78 6.28 3.78 7 0.9Z" strokeWidth={0.8} strokeLinejoin="round" />
      )}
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
      <LogoMark size={MARK[size]} className={to ? WIGGLE : undefined} />
      {showWordmark ? (
        <span className={cx(WORDMARK_FONT, 'font-bold leading-none whitespace-nowrap text-ink stage:text-white', WORD[size])}>
          {/* Bouncy letters are visual only; screen readers get the plain name once. */}
          <span aria-hidden="true" className="select-none">
            {Array.from(APP_NAME, (letter, i) => (
              <span key={i} className={cx('inline-block', BOUNCE[i % BOUNCE.length], i === 0 && 'text-cobalt stage:text-flare')}>
                {letter}
              </span>
            ))}
          </span>
          <span className="sr-only">{APP_NAME}</span>
        </span>
      ) : null}
    </>
  );
  const classes = cx('inline-flex items-center gap-2', className);
  if (to) {
    return (
      <Link to={to} className={cx(classes, 'group min-h-12 rounded-control')} aria-label={linkLabel}>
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
