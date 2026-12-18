/**
 * Small icons for the Christmas cast entry points (kit 24×24 / 2px-stroke grid, decorative).
 */
import type { IconProps } from '../../ui/icons.tsx';

/** Santa hat (same drawing as the presenter bar's Santa mode icon). */
export function IconCastHat({ size = 20, className, ...rest }: IconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className}
      {...rest}
    >
      <path d="M5 16.5C5.5 9.5 9 5 13.5 5c3.2 0 5.6 2.3 6 6.2M15.8 16.5c.4-2.8 1.6-4.7 3.7-5.3" />
      <rect x="3" y="16.5" width="15" height="4.5" rx="2.25" />
      <circle cx="19.6" cy="13.4" r="2" />
    </svg>
  );
}
