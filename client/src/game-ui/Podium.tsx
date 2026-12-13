/**
 * Podium — the final top three. Tied players share a step (competition ranking:
 * "1, 1, 3" puts two names on the top step and the next step is labelled 3rd).
 * Steps rise in order 3rd → 2nd → 1st, then the six answer shapes fall as confetti.
 * Reduced motion: everything appears in place, no confetti.
 */
import { useMemo, type CSSProperties } from 'react';
import type { LeaderboardEntry } from '../../../shared/types.ts';
import { cx } from '../ui/cx.ts';
import { formatNumber, formatOrdinal } from '../ui/format.ts';
import { useReducedMotion } from '../ui/useReducedMotion.ts';
import { OPTION_STYLES } from './options.ts';

export interface PodiumProps {
  /** Podium entries (StageView.podium): top 3 ranks, including ties. */
  entries: readonly LeaderboardEntry[];
  /** Highlight a player (phones). */
  highlightPlayerId?: string | null;
  /** Shape confetti (default true; never under reduced motion). */
  celebrate?: boolean;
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

export function Podium({ entries, highlightPlayerId, celebrate = true, size = 'stage', label = 'Final podium', className }: PodiumProps) {
  const reduced = useReducedMotion();
  const steps = podiumSteps(entries);
  const stage = size === 'stage';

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
                    'flex origin-bottom items-start justify-center rounded-t-[1.25rem] shadow-tile motion-safe:animate-rise',
                    look.height,
                    look.block,
                    stage ? 'pt-4' : 'pt-2',
                  )}
                  style={{ animationDelay: `${look.delay}ms` }}
                >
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

/** Falling answer shapes in the option colours. Deterministic positions; plays once. */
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
