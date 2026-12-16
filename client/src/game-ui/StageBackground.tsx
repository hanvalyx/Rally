import type { ElementType, HTMLAttributes, ReactNode } from 'react';
import { useTheme } from '../lib/theme.tsx';
import { cx } from '../ui/cx.ts';
import { Snowfall, StringLights } from './Festive.tsx';

export interface StageBackgroundProps extends HTMLAttributes<HTMLElement> {
  children: ReactNode;
  /** Element to render (default 'div'; use 'main' when it is the page's main landmark). */
  as?: ElementType;
  /** Fill the viewport height (default true). */
  fullHeight?: boolean;
  /**
   * Holiday decorations behind the content: gentle falling snow plus a string of lights along
   * the top edge (default true). Only ever drawn in the Christmas theme (useTheme().theme); the
   * classic theme has none. Live game pages pass `decorationsForPhase(view.phase)` so
   * questions, timers and scores stay on a clean background; pass false on dense screens and
   * previews. Decorations are aria-hidden, never take clicks, sit below every child, and turn
   * into a still scene with reduced motion.
   */
  decorations?: boolean;
}

/**
 * Should the festive snow + lights (Christmas theme only) run behind a live game screen in this phase?
 * Only on the calm screens: the lobby, the final podium, and while there is no game view yet
 * (connecting, entering a nickname). Every screen with live text a room has to read (countdown,
 * question, locked, reveal, leaderboard, paused) gets a clean background, which keeps projector
 * contrast exactly as designed and stops phones animating decorations while players answer.
 */
export function decorationsForPhase(phase: string | null | undefined): boolean {
  return phase == null || phase === 'LOBBY' || phase === 'FINISHED';
}

/**
 * Deep stage backdrop for host, projector and player screens (the `stage-bg` utility, re-valued
 * per theme in styles.css): classic is the original indigo base with a soft overhead spotlight
 * and an LED dot grid; christmas is the "evergreen night" base with a golden overhead glow, a
 * faint berry-red corner glow and a faint static snow-dot texture, plus optional falling snow and
 * lights layered behind the content. Adds the `stage` class so every kit component inside
 * switches to its dark-surface styles and the focus ring turns flare.
 */
export function StageBackground({ children, as: Tag = 'div', fullHeight = true, decorations = true, className, ...rest }: StageBackgroundProps) {
  const { theme } = useTheme();
  const festive = decorations && theme === 'christmas';
  return (
    <Tag className={cx('stage stage-bg relative isolate text-stage-50', fullHeight && 'min-h-dvh', className)} {...rest}>
      {/* First child + z-index -1 inside this isolated stacking context: always behind the content. */}
      {festive ? (
        <div aria-hidden="true" className="festive-layer" data-festive-decorations="">
          <Snowfall />
          <StringLights />
        </div>
      ) : null}
      {children}
    </Tag>
  );
}
