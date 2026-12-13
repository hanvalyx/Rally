import type { ElementType, HTMLAttributes, ReactNode } from 'react';
import { cx } from '../ui/cx.ts';

export interface StageBackgroundProps extends HTMLAttributes<HTMLElement> {
  children: ReactNode;
  /** Element to render (default 'div'; use 'main' when it is the page's main landmark). */
  as?: ElementType;
  /** Fill the viewport height (default true). */
  fullHeight?: boolean;
}

/**
 * Deep stage backdrop for host, projector and player screens: indigo base, a soft
 * overhead spotlight and an LED dot grid. Adds the `stage` class so every kit
 * component inside switches to its dark-surface styles and the focus ring turns flare.
 */
export function StageBackground({ children, as: Tag = 'div', fullHeight = true, className, ...rest }: StageBackgroundProps) {
  return (
    <Tag className={cx('stage stage-bg relative isolate text-stage-50', fullHeight && 'min-h-dvh', className)} {...rest}>
      {children}
    </Tag>
  );
}
