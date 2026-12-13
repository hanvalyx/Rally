import { cx } from './cx.ts';

export interface SpinnerProps {
  /** px size (default 20). */
  size?: number;
  /** Accessible label. When omitted the spinner is decorative (aria-hidden). */
  label?: string;
  className?: string;
}

/**
 * Indeterminate spinner. Uses currentColor, so it inherits the text colour.
 * Under reduced motion it stops rotating (the global rule) but stays visible.
 */
export function Spinner({ size = 20, label, className }: SpinnerProps) {
  const svg = (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
      focusable="false"
      className={cx('shrink-0 motion-safe:animate-spin', className)}
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.22" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
  if (!label) return svg;
  return (
    <span role="status" className="inline-flex items-center">
      {svg}
      <span className="sr-only">{label}</span>
    </span>
  );
}
