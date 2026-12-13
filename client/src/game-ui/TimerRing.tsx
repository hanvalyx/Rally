/**
 * TimerRing (projector/host) and TimerBar (phones): a draining countdown driven by a
 * server deadline. Announces "10 seconds left", "5 seconds left" and "Time's up"
 * through a polite live region. Under reduced motion the ring steps once per second
 * and the urgent pulse is off.
 */
import { useEffect, useRef, useState } from 'react';
import { cx } from '../ui/cx.ts';
import { useReducedMotion } from '../ui/useReducedMotion.ts';
import { IconPause } from '../ui/icons.tsx';
import { displaySeconds, useCountdown } from './clock.ts';

export interface TimerProps {
  /** Server epoch ms when time runs out (null = not running). */
  deadline: number | null;
  /** Full question duration in ms (ring/bar scale). */
  durationMs: number;
  /** serverNow − Date.now() (see estimateClockOffset). Default 0. */
  clockOffsetMs?: number;
  /** Frozen remaining ms while PAUSED (shows a paused state). */
  pausedRemainingMs?: number | null;
  /** Announce 10s / 5s / time's up to screen readers (default true). Enable on one timer per screen. */
  announce?: boolean;
  className?: string;
}

export interface TimerRingProps extends TimerProps {
  /** Diameter in px (default 132). */
  size?: number;
}

const MILESTONES = [10, 5, 0] as const;

/** Polite announcements when the countdown crosses 10s, 5s and 0. */
function useMilestoneAnnouncer(seconds: number, running: boolean, enabled: boolean): string {
  const [message, setMessage] = useState('');
  const prev = useRef<number | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const before = prev.current;
    prev.current = seconds;
    if (!running || before === null) return;
    for (const m of MILESTONES) {
      if (before > m && seconds <= m) {
        setMessage(m === 0 ? "Time's up" : `${m} seconds left`);
        break;
      }
    }
  }, [seconds, running, enabled]);
  return message;
}

export function TimerRing({
  deadline,
  durationMs,
  clockOffsetMs = 0,
  pausedRemainingMs = null,
  announce = true,
  size = 132,
  className,
}: TimerRingProps) {
  const reduced = useReducedMotion();
  const remaining = useCountdown({ deadline, clockOffsetMs, pausedRemainingMs, smooth: !reduced, tickMs: 200 });
  const paused = pausedRemainingMs !== null;
  // Not started yet (deadline null): show a full ring with the whole duration.
  const ms = remaining ?? durationMs;
  const seconds = displaySeconds(ms);
  const total = Math.max(1, durationMs);
  // Reduced motion: step per whole second instead of draining continuously.
  const progress = Math.min(1, Math.max(0, (reduced ? seconds * 1000 : ms) / total));
  const urgent = !paused && remaining !== null && seconds <= 5 && seconds > 0;
  const message = useMilestoneAnnouncer(seconds, !paused && remaining !== null, announce);

  const stroke = Math.max(8, Math.round(size * 0.085));
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;

  return (
    <div className={cx('relative inline-flex shrink-0 items-center justify-center', className)} style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true" className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} className="stroke-stage-700" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - progress)}
          className={cx(urgent ? 'stroke-bad-bright' : paused ? 'stroke-stage-300' : 'stroke-flare', 'transition-[stroke] duration-300')}
        />
      </svg>
      <div
        role="timer"
        aria-label={paused ? `Paused with ${seconds} seconds left` : `${seconds} seconds left`}
        className={cx('absolute inset-0 flex flex-col items-center justify-center', urgent && 'motion-safe:animate-urgent')}
      >
        <span
          aria-hidden="true"
          className={cx('scoreboard leading-none', urgent ? 'text-bad-bright' : 'text-white')}
          style={{ fontSize: Math.round(size * 0.4) }}
        >
          {seconds}
        </span>
        {paused ? (
          <span aria-hidden="true" className="mt-1 inline-flex items-center gap-1 text-xs font-bold text-stage-200">
            <IconPause size={12} /> Paused
          </span>
        ) : null}
      </div>
      {announce ? (
        <span aria-live="polite" className="sr-only">
          {message}
        </span>
      ) : null}
    </div>
  );
}

export interface TimerBarProps extends TimerProps {
  /** Show the seconds number next to the bar (default true). */
  showSeconds?: boolean;
}

/** Slim horizontal timer for phones. */
export function TimerBar({
  deadline,
  durationMs,
  clockOffsetMs = 0,
  pausedRemainingMs = null,
  announce = true,
  showSeconds = true,
  className,
}: TimerBarProps) {
  const reduced = useReducedMotion();
  const remaining = useCountdown({ deadline, clockOffsetMs, pausedRemainingMs, smooth: !reduced, tickMs: 200 });
  const paused = pausedRemainingMs !== null;
  const ms = remaining ?? durationMs;
  const seconds = displaySeconds(ms);
  const progress = Math.min(1, Math.max(0, (reduced ? seconds * 1000 : ms) / Math.max(1, durationMs)));
  const urgent = !paused && remaining !== null && seconds <= 5 && seconds > 0;
  const message = useMilestoneAnnouncer(seconds, !paused && remaining !== null, announce);

  return (
    <div className={cx('flex items-center gap-3', className)}>
      <div className="h-3 flex-1 overflow-hidden rounded-full bg-stage-700" aria-hidden="true">
        <div
          className={cx('h-full origin-left rounded-full', urgent ? 'bg-bad-bright' : paused ? 'bg-stage-300' : 'bg-flare')}
          style={{ transform: `scaleX(${progress})` }}
        />
      </div>
      {showSeconds ? (
        <span
          role="timer"
          aria-label={paused ? `Paused with ${seconds} seconds left` : `${seconds} seconds left`}
          className={cx('scoreboard w-10 text-right text-2xl leading-none', urgent ? 'text-bad-bright' : 'text-white')}
        >
          <span aria-hidden="true">{seconds}</span>
        </span>
      ) : null}
      {announce ? (
        <span aria-live="polite" className="sr-only">
          {message}
        </span>
      ) : null}
    </div>
  );
}
