import type { ElementType, HTMLAttributes, ReactNode } from 'react';
import { cx } from './cx.ts';

export interface CardProps extends HTMLAttributes<HTMLElement> {
  /** Element to render: 'section' | 'article' | 'div' (default) | 'li' … */
  as?: ElementType;
  /** Inner padding. */
  padding?: 'none' | 'sm' | 'md' | 'lg';
  /**
   * 'raised' (default): white card with hairline + soft shadow (authoring).
   * 'flat': white with hairline, no shadow (nested lists).
   * 'stage': dark panel for stage screens.
   */
  tone?: 'raised' | 'flat' | 'stage';
  children?: ReactNode;
}

const PADDING = { none: '', sm: 'p-4', md: 'p-5 sm:p-6', lg: 'p-6 sm:p-8' } as const;
const TONE = {
  raised: 'on-light bg-surface text-ink border border-line shadow-card',
  flat: 'on-light bg-surface text-ink border border-line',
  stage: 'bg-stage-800/90 text-stage-50 border border-white/10 backdrop-blur-sm',
} as const;

/** Container surface. Light tones set `on-light` so kit components inside stay light even on a stage. */
export function Card({ as: Tag = 'div', padding = 'md', tone = 'raised', className, children, ...rest }: CardProps) {
  return (
    <Tag className={cx('rounded-card', TONE[tone], PADDING[padding], className)} {...rest}>
      {children}
    </Tag>
  );
}
