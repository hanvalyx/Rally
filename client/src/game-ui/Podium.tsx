/**
 * Podium — the final top three. Tied players share a step (competition ranking:
 * "1, 1, 3" puts two names on the top step and the next step is labelled 3rd).
 * Steps rise in order 3rd → 2nd → 1st, then the six answer shapes of the current theme fall as
 * confetti (classic: bolts, hexagons, stars, moons, pluses, drops; christmas: stars, trees,
 * bells, snowflakes, gifts, baubles).
 * Christmas theme (useTheme().theme) only: a holly sprig on the winner's step and Santa
 * (SantaHost, mood "podium") belly-laughing above the lowest step, where the column has the most
 * room. He sits in a shrink-first slot (he shrinks before names do and never covers names or step
 * labels); on the stage his speech bubble stays inside that column. By default he is Rally's drawn
 * cartoon Santa; in Santa mode, `santaPhoto` (host/projector screens only, never phones) puts the
 * host's own face under the hat. The classic theme is the original podium (no mascot, no holly).
 * Reduced motion: everything appears in place, no confetti, Santa stands still on his first line.
 */
import { useMemo, type CSSProperties } from 'react';
import type { LeaderboardEntry } from '../../../shared/types.ts';
import { cx } from '../ui/cx.ts';
import { formatNumber, formatOrdinal } from '../ui/format.ts';
import { useReducedMotion } from '../ui/useReducedMotion.ts';
import { isSantaDataUrl, type SantaPhoto } from '../lib/santaPhoto.ts';
import { useTheme } from '../lib/theme.tsx';
import { HollySprig } from './Festive.tsx';
import { SantaHost } from './SantaHost.tsx';
import { OPTION_STYLES } from './options.ts';

export interface PodiumProps {
  /** Podium entries (StageView.podium): top 3 ranks, including ties. */
  entries: readonly LeaderboardEntry[];
  /** Highlight a player (phones). */
  highlightPlayerId?: string | null;
  /** Shape confetti (default true; never under reduced motion). */
  celebrate?: boolean;
  /** The cartoon Santa mascot laughing beside the steps (default true; Christmas theme only). Decorative. */
  mascot?: boolean;
  /**
   * Santa mode photo from this browser (useSantaPhoto()). When set, Santa wears the host's face
   * (shown even if `mascot` is false; Christmas theme only, ignored in classic). Never pass it on
   * players' phones.
   */
  santaPhoto?: SantaPhoto | null;
  /** 'stage' (default) projector scale, 'phone' compact. */
  size?: 'stage' | 'phone';
  /** Accessible name. Default "Final podium". */
  label?: string;
  className?: string;
}

interface Step {
  rank: number;
  players: LeaderboardEntry[];
}

/** Group entries by rank, best first, at most 3 steps. */
export function podiumSteps(entries: readonly LeaderboardEntry[]): Step[] {
  const byRank = new Map<number, LeaderboardEntry[]>();
  for (const e of entries) {
    const list = byRank.get(e.rank) ?? [];
    list.push(e);
    byRank.set(e.rank, list);
  }
  return [...byRank.entries()]
    .sort((a, b) => a[0] - b[0])
    .slice(0, 3)
    .map(([rank, players]) => ({ rank, players }));
}

// Visual slot by finishing position (0 = winner). Step heights are % of the column (names sit above).
const SLOT = [
  { height: 'h-[58%]', block: 'bg-flare text-ink', delay: 1000, order: 'order-2' },
  { height: 'h-[44%]', block: 'bg-stage-100 text-ink', delay: 500, order: 'order-1' },
  { height: 'h-[32%]', block: 'bg-opt-a text-on-opt-a', delay: 0, order: 'order-3' },
] as const;

export function Podium({
  entries,
  highlightPlayerId,
  celebrate = true,
  mascot = true,
  santaPhoto,
  size = 'stage',
  label = 'Final podium',
  className,
}: PodiumProps) {
  const reduced = useReducedMotion();
  const { theme } = useTheme();
  const festive = theme === 'christmas';
  const steps = podiumSteps(entries);
  const stage = size === 'stage';
  const santa = festive && santaPhoto && isSantaDataUrl(santaPhoto.dataUrl) ? santaPhoto : null;
  const showSanta = festive && (mascot || santa !== null);

  if (steps.length === 0) {
    return <p className={cx('text-center text-stage-200', className)}>No one scored this time.</p>;
  }

  return (
    <div className={cx('relative w-full', className)}>
      {celebrate && !reduced ? <Confetti /> : null}
      <ol
        aria-label={label}
        className={cx('relative mx-auto flex items-end justify-center', stage ? 'h-[clamp(20rem,52vh,34rem)] max-w-5xl gap-[clamp(0.75rem,2vw,2rem)]' : 'h-80 gap-2')}
      >
        {steps.map((step, slot) => {
          const look = SLOT[slot];
          const shown = step.players.slice(0, 3);
          const extra = step.players.length - shown.length;
          const names = step.players.map((p) => p.nickname).join(', ');
          return (
            <li key={step.rank} className={cx('flex h-full min-w-0 flex-1 flex-col justify-end', look.order, stage ? 'max-w-80' : 'max-w-36')}>
              <span className="sr-only">
                {`${formatOrdinal(step.rank)} place${step.players.length > 1 ? ' (tied)' : ''}: ${names}, ${formatNumber(step.players[0].score)} points`}
              </span>
              <div aria-hidden="true" className="flex h-full flex-col justify-end">
                {/* Santa laughs from the free space above the lowest step; shrinks first if crowded. */}
                {showSanta && slot === steps.length - 1 ? (
                  <div
                    className={cx('flex min-h-0 shrink-[40] items-end justify-center', stage ? 'mb-2 h-[clamp(4.5rem,14vh,9rem)]' : 'mb-1 h-20')}
                    // A size container, so the speech bubble can bow out when the slot gets squeezed.
                    style={{ containerType: 'size' }}
                  >
                    <div className="festive-pop h-full min-w-0 max-w-full" style={{ animationDelay: `${look.delay + 1100}ms` }}>
                      <SantaHost
                        photo={santa?.dataUrl}
                        adjust={santa?.adjust}
                        mood="podium"
                        size="100%"
                        animated={celebrate}
                        // The bubble stays inside this column (it shrinks/wraps; bottom-aligned so a tall
                        // bubble can only grow upward, never over the names below), points toward the
                        // centre when Santa stands on the rightmost step, and hides when crowded names
                        // squeeze Santa below 4.5rem (no talking bubble without a Santa).
                        bubble={!stage ? 'none' : slot === 2 ? 'left' : 'right'}
                        bubbleClassName="max-w-[11rem] text-[clamp(0.85rem,0.6rem+0.4vw,1.1rem)] [@container_(max-height:4.5rem)]:hidden"
                        className="h-full items-end!"
                      />
                    </div>
                  </div>
                ) : null}
                {/* Names above the step */}
                <div
                  className="mb-3 flex flex-col items-center gap-1.5 text-center motion-safe:animate-pop-in"
                  style={{ animationDelay: `${look.delay + 450}ms` }}
                >
                  {shown.map((p) => {
                    const me = highlightPlayerId != null && p.playerId === highlightPlayerId;
                    return (
                      <span
                        key={p.playerId}
                        className={cx(
                          'max-w-full truncate rounded-full font-bold',
                          stage ? 'px-4 py-1 text-[clamp(1.25rem,0.8rem+1vw,2.1rem)]' : 'px-2.5 py-0.5 text-sm',
                          me ? 'bg-flare text-ink' : 'text-white',
                        )}
                      >
                        {p.nickname}
                        {me ? ' (you)' : ''}
                      </span>
                    );
                  })}
                  {extra > 0 ? <span className="text-sm font-semibold text-stage-200">and {extra} more</span> : null}
                  <span className={cx('scoreboard text-stage-200', stage ? 'text-[clamp(1.1rem,0.7rem+0.8vw,1.75rem)]' : 'text-sm')}>
                    {formatNumber(step.players[0].score)} pts
                  </span>
                </div>
                {/* The step itself */}
                <div
                  className={cx(
                    festive
                      ? 'relative flex origin-bottom items-start justify-center rounded-t-[1.5rem] shadow-tile motion-safe:animate-rise'
                      : 'flex origin-bottom items-start justify-center rounded-t-[1.25rem] shadow-tile motion-safe:animate-rise',
                    look.height,
                    look.block,
                    stage ? 'pt-4' : 'pt-2',
                  )}
                  style={{ animationDelay: `${look.delay}ms` }}
                >
                  {festive && slot === 0 ? (
                    <HollySprig
                      size={stage ? 64 : 34}
                      className={cx('absolute', stage ? '-left-4 -top-3.5 h-auto w-[clamp(2.75rem,1.5rem+2.5vw,4.5rem)]' : '-left-2 -top-2.5')}
                    />
                  ) : null}
                  <span className={cx('scoreboard leading-none', stage ? 'text-[clamp(2.5rem,1.5rem+3vw,5.5rem)]' : 'text-4xl')}>
                    {formatOrdinal(step.rank)}
                  </span>
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/**
 * Falling answer shapes in the option colours (the current theme's set: OPTION_STYLES' Icon follows
 * the theme). Deterministic positions; plays once.
 */
function Confetti() {
  const pieces = useMemo(() => {
    const rand = (seed: number) => {
      const x = Math.sin(seed * 9301 + 49297) * 233280;
      return x - Math.floor(x);
    };
    return Array.from({ length: 42 }, (_, i) => {
      const style = OPTION_STYLES[i % OPTION_STYLES.length];
      return {
        id: i,
        style,
        left: rand(i + 1) * 100,
        size: 14 + Math.round(rand(i + 7) * 18),
        duration: 3.2 + rand(i + 13) * 2.4,
        delay: 1.2 + rand(i + 19) * 2.2,
        drift: Math.round((rand(i + 23) - 0.5) * 160),
        spin: Math.round(360 + rand(i + 29) * 540) * (i % 2 ? 1 : -1),
      };
    });
  }, []);
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0 overflow-hidden">
      {pieces.map((p) => (
        <span
          key={p.id}
          className={cx('absolute -top-10 animate-confetti', p.style.text)}
          style={
            {
              left: `${p.left}%`,
              '--confetti-duration': `${p.duration}s`,
              '--confetti-delay': `${p.delay}s`,
              '--confetti-drift': `${p.drift}px`,
              '--confetti-spin': `${p.spin}deg`,
            } as CSSProperties
          }
        >
          <p.style.Icon size={p.size} />
        </span>
      ))}
    </div>
  );
}
