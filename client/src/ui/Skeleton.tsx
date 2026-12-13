import type { CSSProperties } from 'react';
import { cx } from './cx.ts';

export interface SkeletonProps {
  /** Size/shape via classes, e.g. "h-6 w-40" or "h-32 w-full rounded-card". */
  className?: string;
  style?: CSSProperties;
}

/** Placeholder block shown while content loads. Decorative (aria-hidden); pair with a status message. */
export function Skeleton({ className, style }: SkeletonProps) {
  return (
    <span
      aria-hidden="true"
      style={style}
      className={cx('block rounded-lg bg-stage-100 motion-safe:animate-shimmer stage:bg-white/10', className)}
    />
  );
}

export interface SkeletonTextProps {
  lines?: number;
  className?: string;
}

/** A few lines of text placeholder; the last line is shorter. */
export function SkeletonText({ lines = 3, className }: SkeletonTextProps) {
  return (
    <span aria-hidden="true" className={cx('flex flex-col gap-2', className)}>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} className={cx('h-3.5', i === lines - 1 && lines > 1 ? 'w-3/5' : 'w-full')} />
      ))}
    </span>
  );
}
