import type { ElementType, HTMLAttributes, ReactNode } from 'react';

export interface VisuallyHiddenProps extends HTMLAttributes<HTMLElement> {
  children: ReactNode;
  /** Element to render (default span). */
  as?: ElementType;
}

/** Content for screen readers only (Tailwind `sr-only`). */
export function VisuallyHidden({ as: Tag = 'span', children, className, ...rest }: VisuallyHiddenProps) {
  return (
    <Tag className={className ? `sr-only ${className}` : 'sr-only'} {...rest}>
      {children}
    </Tag>
  );
}
