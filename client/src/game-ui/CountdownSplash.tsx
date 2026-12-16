/**
 * CountdownSplash — the get-ready moment before a question opens (COUNTDOWN phase):
 * "Question 3 of 10", the prompt, and a big 3-2-1 driven by countdownEndsAt.
 * The question is announced once to screen readers; the digits are decorative.
 *
 * With an image (`imageUrl`): the upcoming question's picture is shown next to the 3-2-1 —
 * side by side on wide screens (projector, from `lg`: picture left, digits right), stacked on
 * narrow screens and phones with the digits ABOVE the picture (so they always stay on screen) —
 * framed with the question's own settings (QuestionImage, context 'countdown'; phones follow the
 * phone view and skip the picture when it is hidden there). The digits keep their full size. The
 * image is also preloaded, so the question screen shows it instantly.
 * Answer options are never part of this screen (the server does not send them before the
 * question opens). Without an image the splash renders exactly as before.
 */
import { useEffect, useState, type ReactNode } from 'react';
import type { ImageDisplay, QuestionType } from '../../../shared/types.ts';
import { resolveImageDisplay } from '../../../shared/imageDisplay.ts';
import { cx } from '../ui/cx.ts';
import { displaySeconds, useCountdown } from './clock.ts';
import { QUESTION_TYPE_HINTS } from './options.ts';
import { QuestionImage } from './QuestionImage.tsx';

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
  /** The upcoming question's image (PublicQuestion.imageUrl), shown next to the countdown. */
  imageUrl?: string | null;
  imageAlt?: string;
  /** Image framing (PublicQuestion.imageDisplay); null / omitted = the original look. */
  imageDisplay?: ImageDisplay | null;
  className?: string;
}

/** Start loading an image now so it is in the browser cache when the question opens. */
function usePreloadImage(src: string | null): void {
  useEffect(() => {
    if (!src || typeof Image === 'undefined') return;
    const img = new Image();
    img.decoding = 'async';
    img.src = src;
  }, [src]);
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
  imageUrl = null,
  imageAlt = '',
  imageDisplay = null,
  className,
}: CountdownSplashProps) {
  const remaining = useCountdown({ deadline: endsAt, clockOffsetMs, pausedRemainingMs, tickMs: 100 });
  const n = displaySeconds(remaining);
  const stage = size === 'stage';
  // Phones only show the picture when the question's phone view has it switched on.
  const image = imageUrl && (stage || resolveImageDisplay(imageDisplay).phone.show) ? imageUrl : null;
  usePreloadImage(image);

  // Populate the live region after mount so the announcement is reliably spoken.
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    const t = window.setTimeout(
      () => setAnnouncement(`Question ${questionNumber} of ${totalQuestions}${prompt ? `: ${prompt}` : ''}. Get ready.`),
      50,
    );
    return () => window.clearTimeout(t);
  }, [questionNumber, totalQuestions, prompt]);

  const label = (
    <p className={cx('type-display font-bold text-flare', stage ? 'text-[clamp(1.75rem,1rem+1.6vw,3rem)]' : 'text-2xl')}>
      Question {questionNumber} of {totalQuestions}
    </p>
  );
  const hint = type ? <p className={cx('font-semibold text-stage-200', stage ? 'text-2xl' : 'text-base')}>{QUESTION_TYPE_HINTS[type]}</p> : null;
  const dial = (extra?: string): ReactNode => (
    <div
      aria-hidden="true"
      className={cx('relative grid place-items-center', stage ? 'h-[clamp(9rem,6rem+12vw,20rem)] w-[clamp(9rem,6rem+12vw,20rem)]' : 'h-32 w-32', extra)}
    >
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
  );
  const pausedNote = pausedRemainingMs !== null ? <p className="text-lg font-semibold text-stage-200">Paused by the host</p> : null;
  const status = (
    <span role="status" className="sr-only">
      {announcement}
    </span>
  );

  if (!image) {
    return (
      <section
        aria-label={`Question ${questionNumber} of ${totalQuestions}, starting soon`}
        className={cx('flex flex-col items-center justify-center text-center', stage ? 'gap-8 px-8 py-12' : 'gap-5 px-5 py-8', className)}
      >
        {label}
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
        {hint}
        {dial()}
        {pausedNote}
        {status}
      </section>
    );
  }

  // With the picture: a little tighter vertically so prompt + image + digits fit a 768p projector
  // or a phone; the digits keep their size and the image takes the room that is left.
  return (
    <section
      aria-label={`Question ${questionNumber} of ${totalQuestions}, starting soon`}
      data-countdown-image=""
      className={cx(
        'flex flex-col items-center justify-center text-center',
        stage ? 'gap-[clamp(0.75rem,2.5vh,2rem)] px-8 py-[clamp(1rem,3vh,2.5rem)]' : 'gap-4 px-5 py-6',
        className,
      )}
    >
      {label}
      {prompt ? (
        <h2
          className={cx(
            'font-bold text-white',
            stage ? 'max-w-[34ch] text-[clamp(2.25rem,1rem+2.2vw,4rem)] leading-[1.08]' : 'max-w-[24ch] text-[1.625rem] leading-tight',
          )}
        >
          {prompt}
        </h2>
      ) : null}
      {hint}
      <div
        className={cx(
          'flex w-full min-w-0 flex-col items-center justify-center',
          stage ? 'max-w-7xl gap-[clamp(1.25rem,3vw,4rem)] lg:flex-row' : 'gap-4',
        )}
      >
        <QuestionImage
          src={image}
          alt={imageAlt}
          display={imageDisplay}
          variant={stage ? 'stage' : 'phone'}
          context="countdown"
          // Full width when stacked (a definite width for framed pictures), the free space beside the digits from lg.
          className={stage ? 'w-full min-w-0 max-w-full lg:w-auto lg:flex-1' : 'max-w-full'}
        />
        {/* Whenever the two are stacked (phones always; the projector below lg, e.g. a portrait tablet or a
            narrow window) the digits come first, so a tall picture, a long prompt or the host's presenter
            bar can never push them off-screen; nobody scrolls during a 3-second countdown. From lg the
            picture sits to the left of the digits. */}
        {dial(stage ? 'shrink-0 max-lg:order-first' : 'shrink-0 order-first')}
      </div>
      {pausedNote}
      {status}
    </section>
  );
}
