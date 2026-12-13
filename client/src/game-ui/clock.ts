/**
 * Server-clock helpers for timers.
 *
 * The server sends `serverNow` with every session_state. Estimate the offset once per
 * message:  clockOffsetMs = estimateClockOffset(msg.serverNow)
 * and the server's current time is then  Date.now() + clockOffsetMs.
 * Deadlines (`deadline`, `countdownEndsAt`) are server epoch ms.
 */
import { useEffect, useRef, useState } from 'react';

/** serverNow − local now. Positive when the server clock is ahead. */
export function estimateClockOffset(serverNow: number, receivedAt: number = Date.now()): number {
  return serverNow - receivedAt;
}

export interface CountdownInput {
  /** Server epoch ms when the timer reaches zero (null = no running timer). */
  deadline: number | null;
  /** serverNow − Date.now(); default 0. */
  clockOffsetMs?: number;
  /** When set, the timer is frozen at this many ms (PAUSED). */
  pausedRemainingMs?: number | null;
  /** Re-render on every animation frame (smooth rings). Default false. */
  smooth?: boolean;
  /** Tick interval when not smooth (default 250 ms). */
  tickMs?: number;
}

/** Remaining ms (≥ 0) for a server deadline, or null when there is no timer. */
export function remainingMs({ deadline, clockOffsetMs = 0, pausedRemainingMs }: CountdownInput): number | null {
  if (pausedRemainingMs !== null && pausedRemainingMs !== undefined) return Math.max(0, pausedRemainingMs);
  if (deadline === null) return null;
  return Math.max(0, deadline - (Date.now() + clockOffsetMs));
}

/**
 * Live remaining time for a server deadline. Coarse (250 ms) by default so large pages
 * don't re-render every frame; pass smooth: true only in small leaf components.
 */
export function useCountdown(input: CountdownInput): number | null {
  const { deadline, clockOffsetMs = 0, pausedRemainingMs = null, smooth = false, tickMs = 250 } = input;
  const [value, setValue] = useState<number | null>(() => remainingMs({ deadline, clockOffsetMs, pausedRemainingMs }));
  const last = useRef<number | null>(value);

  useEffect(() => {
    const read = () => remainingMs({ deadline, clockOffsetMs, pausedRemainingMs });
    const update = () => {
      const next = read();
      // Skip renders that would show the same thing in coarse mode.
      if (smooth || next === null || last.current === null || Math.abs(next - last.current) >= 50 || next === 0) {
        last.current = next;
        setValue(next);
      }
      return next;
    };
    update();
    if (pausedRemainingMs !== null || deadline === null) return;

    let raf = 0;
    let timer = 0;
    if (smooth) {
      const loop = () => {
        const r = update();
        if (r !== null && r > 0) raf = requestAnimationFrame(loop);
      };
      raf = requestAnimationFrame(loop);
    } else {
      timer = window.setInterval(() => {
        const r = update();
        if (r === null || r <= 0) window.clearInterval(timer);
      }, tickMs);
    }
    return () => {
      cancelAnimationFrame(raf);
      window.clearInterval(timer);
    };
  }, [deadline, clockOffsetMs, pausedRemainingMs, smooth, tickMs]);

  return value;
}

/** Whole seconds to display for a remaining ms value (ceil, so "1" shows until zero). */
export function displaySeconds(ms: number | null): number {
  return ms === null ? 0 : Math.ceil(ms / 1000);
}
