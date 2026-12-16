import type { HTMLAttributes, ReactNode } from 'react';
import { cx } from './cx.ts';

export type BadgeTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'brand' | 'ink' | 'outline';

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  size?: 'sm' | 'md';
  /** Leading decorative icon. */
  icon?: ReactNode;
  /** Small coloured dot before the text (still pair with text — never colour alone). */
  dot?: boolean;
  children: ReactNode;
}

// All text/background pairings are ≥ 4.5:1.
const TONES: Record<BadgeTone, string> = {
  neutral: 'bg-stage-100 text-ink-muted stage:bg-white/10 stage:text-stage-100',
  // On stage: Classic keeps the original cobalt-blue tint; Christmas uses an icy tint (its cobalt is holly red).
  info: 'bg-info-soft text-info stage:bg-cobalt/25 christmas:stage:bg-opt-d/20 stage:text-stage-50',
  success: 'bg-good-soft text-good stage:bg-good-bright/15 stage:text-good-bright',
  warning: 'bg-warn-soft text-warn stage:bg-flare/15 stage:text-flare',
  danger: 'bg-bad-soft text-bad stage:bg-bad-bright/15 stage:text-bad-bright',
  brand: 'bg-flare text-ink',
  ink: 'bg-ink text-white stage:bg-white stage:text-ink',
  outline: 'border border-line-strong text-ink-muted stage:border-stage-400 stage:text-stage-100',
};

const DOTS: Record<BadgeTone, string> = {
  neutral: 'bg-ink-subtle',
  info: 'bg-info',
  success: 'bg-good',
  warning: 'bg-warn',
  danger: 'bg-bad',
  brand: 'bg-ink',
  ink: 'bg-flare',
  outline: 'bg-ink-subtle',
};

/** Compact status label. Sentence case; keep it to one or two words. */
export function Badge({ tone = 'neutral', size = 'sm', icon, dot, className, children, ...rest }: BadgeProps) {
  return (
    <span
      className={cx(
        'inline-flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-full font-semibold',
        size === 'sm' ? 'h-6 px-2.5 text-xs' : 'h-7 px-3 text-sm',
        TONES[tone],
        className,
      )}
      {...rest}
    >
      {dot ? <span aria-hidden="true" className={cx('h-1.5 w-1.5 shrink-0 rounded-full', DOTS[tone])} /> : null}
      {icon ? <span className="inline-flex shrink-0">{icon}</span> : null}
      <span className="truncate">{children}</span>
    </span>
  );
}
