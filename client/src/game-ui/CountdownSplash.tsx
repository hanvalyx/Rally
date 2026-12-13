/**
 * CountdownSplash — the get-ready moment before a question opens (COUNTDOWN phase):
 * "Question 3 of 10", the prompt, and a big 3-2-1 driven by countdownEndsAt.
 * The question is announced once to screen readers; the digits are decorative.
 */
import { useEffect, useState } from 'react';
import type { QuestionType } from '../../../shared/types.ts';
import { cx } from '../ui/cx.ts';
import { displaySeconds, useCountdown } from './clock.ts';
import { QUESTION_TYPE_HINTS } from './options.ts';

export interface CountdownSplashProps {
  /** 1-based question number. */
  questionNumber: number;
  totalQuestions: number;
  /** Prompt to preview during the countdown (optional). */
  prompt?: string | null;
  /** Shows the instruction for the type (e.g. "Pick every correct answer"). */
  type?: QuestionType;
  /** Server epoch ms when the countdown ends (StageView.countdownEndsAt). */
  endsAt: number | null;
  clockOffsetMs?: number;
  /** Frozen remaining ms while paused. */
  pausedRemainingMs?: number | null;
  /** 'stage' = projector scale (default); 'phone' = compact. */
  size?: 'stage' | 'phone';
  className?: string;
}

export function CountdownSplash({
  questionNumber,
  totalQuestions,
  prompt,
  type,
  endsAt,
  clockOffsetMs = 0,
  pausedRemainingMs = null,
  size = 'stage',
  className,
}: CountdownSplashProps) {
  const remaining = useCountdown({ deadline: endsAt, clockOffsetMs, pausedRemainingMs, tickMs: 100 });
  const n = displaySeconds(remaining);
  const stage = size === 'stage';

  // Populate the live region after mount so the announcement is reliably spoken.
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    const t = window.setTimeout(
      () => setAnnouncement(`Question ${questionNumber} of ${totalQuestions}${prompt ? `: ${prompt}` : ''}. Get ready.`),
      50,
    );
    return () => window.clearTimeout(t);
  }, [questionNumber, totalQuestions, prompt]);

  return (
    <section
      aria-label={`Question ${questionNumber} of ${totalQuestions}, starting soon`}
      className={cx('flex flex-col items-center justify-center text-center', stage ? 'gap-8 px-8 py-12' : 'gap-5 px-5 py-8', className)}
    >
      <p className={cx('type-display font-bold text-flare', stage ? 'text-[clamp(1.75rem,1rem+1.6vw,3rem)]' : 'text-2xl')}>
        Question {questionNumber} of {totalQuestions}
      </p>
      {prompt ? (
        <h2
          className={cx(
            'max-w-[24ch] font-bold text-white',
            stage ? 'text-stage-prompt' : 'text-[1.625rem] leading-tight',
          )}
        >
          {prompt}
        </h2>
      ) : null}
      {type ? <p className={cx('font-semibold text-stage-200', stage ? 'text-2xl' : 'text-base')}>{QUESTION_TYPE_HINTS[type]}</p> : null}
      <div aria-hidden="true" className={cx('relative grid place-items-center', stage ? 'h-[clamp(9rem,6rem+12vw,20rem)] w-[clamp(9rem,6rem+12vw,20rem)]' : 'h-32 w-32')}>
        <span className="absolute inset-0 rounded-full border-[6px] border-stage-600" />
        <span
          key={n}
          className={cx(
            'scoreboard leading-none text-white motion-safe:animate-tick',
            stage ? 'text-[clamp(5rem,3rem+8vw,13rem)]' : 'text-7xl',
          )}
        >
          {pausedRemainingMs !== null ? '||' : n > 0 ? n : 'Go'}
        </span>
      </div>
      {pausedRemainingMs !== null ? <p className="text-lg font-semibold text-stage-200">Paused by the host</p> : null}
      <span role="status" className="sr-only">
        {announcement}
      </span>
    </section>
  );
}
