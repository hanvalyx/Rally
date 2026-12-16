/**
 * Preview frames for authoring:
 *  - ProjectorPreview: renders the real QuestionStage on a virtual 1920×1080 stage and scales
 *    it to fit its container, so the preview keeps projector proportions at any width.
 *  - PhonePreview: the player's answer screen (PhoneAnswerButton grid) inside a phone-sized frame.
 * Both use the game-ui components, so what you see is what players see.
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { PublicQuestion, RevealInfo } from '../../../../../shared/types.ts';
import {
  PhoneAnswerButton,
  PhoneAnswerGrid,
  QUESTION_TYPE_HINTS,
  QuestionStage,
  StageBackground,
  TimerBar,
  TimerRing,
  type AnswerTileState,
} from '../../../game-ui/index.ts';
import { QuestionImage, QuestionImageViewport } from '../../../game-ui/QuestionImage.tsx';
import { cx } from '../../../ui/index.ts';

const STAGE_W = 1920;
const STAGE_H = 1080;
/** A typical phone viewport height (CSS px), for the phone-size image presets in previews. */
export const PHONE_VIEWPORT_H = 740;
/** Overrides PhoneAnswerGrid's viewport-based `sm:grid-cols-2` inside the phone frame. */
export const PHONE_SINGLE_COLUMN = 'grid-cols-1!';

export interface ScaledCanvasProps {
  children: ReactNode;
  className?: string;
  label?: string;
  /** Virtual canvas size (default 1920×1080, a projector). */
  width?: number;
  height?: number;
  /** Screen height the question image sizes itself for (default: the canvas height). */
  viewportHeight?: number;
}

/**
 * Scale children authored for a width×height canvas down to the container width. Question images
 * inside size themselves for that virtual screen (QuestionImageViewport), not the author's window.
 */
export function ScaledCanvas({ children, className, label, width = STAGE_W, height = STAGE_H, viewportHeight }: ScaledCanvasProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.25);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setScale(el.clientWidth / width || 0.25);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [width]);

  return (
    <div
      ref={ref}
      role={label ? 'region' : undefined}
      aria-label={label}
      className={cx('relative w-full overflow-hidden rounded-card bg-stage-900 shadow-card ring-1 ring-ink/10', className)}
      style={{ aspectRatio: `${width} / ${height}` }}
    >
      <div className="absolute left-0 top-0 origin-top-left" style={{ width, height, transform: `scale(${scale})` }}>
        <QuestionImageViewport value={viewportHeight ?? height}>{children}</QuestionImageViewport>
      </div>
    </div>
  );
}

export interface ProjectorPreviewProps {
  question: PublicQuestion;
  /** Show the reveal look (correct answers ringed, explanation shown). */
  reveal?: RevealInfo | null;
  className?: string;
  /** Accessible region label; omit for decorative previews (then pass ariaHidden). */
  label?: string;
  /** Hide from assistive tech (e.g. the editor's live mini preview duplicates the form). */
  ariaHidden?: boolean;
}

export function ProjectorPreview({ question, reveal, className, label, ariaHidden }: ProjectorPreviewProps) {
  return (
    <div aria-hidden={ariaHidden || undefined} inert={ariaHidden || undefined} className={className}>
      <ScaledCanvas label={ariaHidden ? undefined : label}>
        <StageBackground fullHeight={false} decorations={false} className="flex h-full flex-col p-14">
          <QuestionStage
            question={question}
            reveal={reveal ?? null}
            showCounts={false}
            timer={<TimerRing deadline={null} durationMs={question.durationSec * 1000} announce={false} size={150} />}
          />
        </StageBackground>
      </ScaledCanvas>
    </div>
  );
}

export interface PhonePreviewProps {
  question: PublicQuestion;
  /** Option ids marked correct (only used when showCorrect). */
  correctIds: readonly string[];
  showCorrect: boolean;
  /** Simulated selection (preview only). */
  selected: readonly string[];
  onSelect: (optionId: string) => void;
  className?: string;
}

export function PhonePreview({ question, correctIds, showCorrect, selected, onSelect, className }: PhonePreviewProps) {
  const correct = new Set(correctIds);
  const multi = question.type === 'multi';
  const stateFor = (id: string): AnswerTileState => {
    if (!showCorrect || !question.scored || correct.size === 0) return 'idle';
    if (correct.has(id)) return 'correct';
    return selected.includes(id) ? 'incorrect' : 'dimmed';
  };

  return (
    <div className={cx('mx-auto w-full max-w-[20rem]', className)}>
      <div className="relative aspect-[9/18.5] overflow-hidden rounded-[2.75rem] border-[10px] border-ink bg-ink shadow-pop">
        <div aria-hidden="true" className="absolute left-1/2 top-1.5 z-10 h-5 w-24 -translate-x-1/2 rounded-full bg-ink" />
        <StageBackground fullHeight={false} decorations={false} className="flex h-full flex-col gap-3 px-3 pb-3 pt-9">
          <div className="flex items-center justify-between gap-2 text-xs font-semibold text-stage-200">
            <span>
              Question {question.index + 1} of {question.total}
            </span>
            <span className="rounded-full bg-white/10 px-2 py-0.5 text-stage-100">{QUESTION_TYPE_HINTS[question.type]}</span>
          </div>
          <p className="line-clamp-3 text-base font-bold leading-snug text-white">{question.prompt}</p>
          <TimerBar deadline={null} durationMs={question.durationSec * 1000} announce={false} />
          {question.imageUrl ? (
            <QuestionImageViewport value={PHONE_VIEWPORT_H}>
              <QuestionImage src={question.imageUrl} alt={question.imageAlt} display={question.imageDisplay} variant="phone" className="shrink-0" />
            </QuestionImageViewport>
          ) : null}
          {/* PhoneAnswerGrid picks columns from the *viewport* width (sm:), which is always wide on
              the author's desktop. This frame is phone-sized, so force the narrow-phone layout:
              two options stack full-width, as players see them. */}
          <PhoneAnswerGrid count={question.options.length} className={question.options.length <= 2 ? PHONE_SINGLE_COLUMN : undefined}>
            {question.options.map((o, i) => (
              <PhoneAnswerButton
                key={o.id}
                option={o}
                index={i}
                multi={multi}
                selected={selected.includes(o.id)}
                state={stateFor(o.id)}
                onSelect={onSelect}
                className="min-h-0! p-2!"
              />
            ))}
          </PhoneAnswerGrid>
        </StageBackground>
      </div>
    </div>
  );
}
