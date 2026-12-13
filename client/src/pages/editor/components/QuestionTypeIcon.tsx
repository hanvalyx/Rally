/**
 * Small stroke icons for the four question types (24×24, 2px strokes, currentColor),
 * matching the ui/icons.tsx set. Decorative: always pair with a text label.
 */
import type { ReactNode } from 'react';
import type { QuestionType } from '../../../../../shared/types.ts';

const PATHS: Record<QuestionType, ReactNode> = {
  // Radio button
  single: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="3.5" fill="currentColor" stroke="none" />
    </>
  ),
  // Two ticked boxes
  multi: (
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
      <path d="M5.4 7.1l1.4 1.4 2-2.4" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
      <path d="M5.4 17.1l1.4 1.4 2-2.4" />
      <path d="M14 7h6.5M14 17h6.5" />
    </>
  ),
  // Tick and cross
  truefalse: (
    <>
      <path d="M3.5 12.5l3 3 5-6" />
      <path d="M14.5 9l6 6M20.5 9l-6 6" />
    </>
  ),
  // Bar chart
  poll: (
    <>
      <path d="M5 20v-7M12 20V5M19 20v-10" strokeWidth={3} />
    </>
  ),
};

export function QuestionTypeIcon({ type, size = 20, className }: { type: QuestionType; size?: number; className?: string }) {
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
    >
      {PATHS[type]}
    </svg>
  );
}
