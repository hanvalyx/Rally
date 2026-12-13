/**
 * QuestionStage — projector/host layout for an open or revealed question:
 *
 *   Question 3 of 10  [Pick one answer]              12 of 30 answered
 *   Which planet has the most moons?                         ( 14 )
 *                         [ optional image ]
 *   ┌ ⚡ A  Saturn ───────┐  ┌ ⬢ B  Jupiter ──────┐
 *   └────────────────────┘  └────────────────────┘
 *   ┌ ★ C  Uranus ───────┐  ┌ ☾ D  Neptune ──────┐
 *   └────────────────────┘  └────────────────────┘
 *   [footer slot: host controls]
 *
 * Pass `reveal` to switch to the reveal look (correct tiles ringed, others dimmed,
 * counts shown, explanation panel). Polls never mark anything correct.
 */
import type { ReactNode } from 'react';
import type { PublicOption, PublicQuestion, RevealInfo } from '../../../shared/types.ts';
import { cx } from '../ui/cx.ts';
import { formatNumber } from '../ui/format.ts';
import { IconInfo } from '../ui/icons.tsx';
import { AnswerTile, type AnswerTileState } from './AnswerTile.tsx';
import { QUESTION_TYPE_HINTS } from './options.ts';

export interface QuestionStageProps {
  question: PublicQuestion;
  /** Timer element, e.g. <TimerRing … />. Hidden when omitted. */
  timer?: ReactNode;
  /** Players who answered so far (shown with playerCount). */
  answeredCount?: number;
  playerCount?: number;
  /** Reveal data (REVEAL phase): marks correct options, shows counts + explanation. */
  reveal?: RevealInfo | null;
  /** Override the state of each tile (wins over `reveal`). */
  optionState?: (option: PublicOption, index: number) => AnswerTileState;
  /** Show per-option counts (default: true when `reveal` is given). */
  showCounts?: boolean;
  /** Extra content under the header (e.g. "Paused by the host"). */
  notice?: ReactNode;
  /** Bottom slot (host controls, join strip). */
  footer?: ReactNode;
  /** Replace the option grid (e.g. with <RevealBars/>). */
  children?: ReactNode;
  className?: string;
}

/**
 * Option grid columns + image height cap, so every tile fits a 1080p or 768p projector.
 * Picture answers go on one row where the screen is wide enough (3–4 across at lg/xl), and
 * the image cap shrinks with the number of rows the grid will need.
 * Below `sm` (a phone, e.g. a host running the session from one) every layout is a single
 * column: a stage-size tile needs roughly 300px for its icon, letter and text.
 */
export function optionLayout(n: number, hasOptionImages: boolean): { cols: string; image: string | undefined } {
  if (!hasOptionImages) {
    return { cols: n <= 4 ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3', image: undefined };
  }
  if (n <= 2) return { cols: 'grid-cols-1 sm:grid-cols-2', image: 'max-h-[clamp(4rem,18vh,12rem)] sm:max-h-[clamp(5rem,30vh,22rem)]' };
  if (n === 3) return { cols: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3', image: 'max-h-[clamp(4rem,15vh,12rem)] lg:max-h-[clamp(5rem,28vh,20rem)]' };
  if (n === 4) return { cols: 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-4', image: 'max-h-[clamp(4rem,15vh,12rem)] xl:max-h-[clamp(5rem,28vh,20rem)]' };
  return { cols: 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-3', image: 'max-h-[clamp(3.5rem,10vh,9rem)] xl:max-h-[clamp(4rem,15vh,12rem)]' };
}

export function QuestionStage({
  question,
  timer,
  answeredCount,
  playerCount,
  reveal,
  optionState,
  showCounts,
  notice,
  footer,
  children,
  className,
}: QuestionStageProps) {
  const counts = reveal?.counts ?? null;
  const withCounts = showCounts ?? !!reveal;
  const correct = new Set(reveal?.correctOptionIds ?? []);
  const hasOptionImages = question.options.some((o) => o.imageUrl);
  const n = question.options.length;

  const stateFor = (o: PublicOption, i: number): AnswerTileState => {
    if (optionState) return optionState(o, i);
    if (!reveal || !question.scored || correct.size === 0) return 'idle';
    return correct.has(o.id) ? 'correct' : 'dimmed';
  };

  const layout = optionLayout(n, hasOptionImages);

  return (
    <section aria-labelledby={`q-${question.id}-prompt`} className={cx('flex min-h-0 flex-1 flex-col gap-[clamp(1rem,2.2vh,2rem)]', className)}>
      {/* Header row */}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <p className="type-display font-bold text-[clamp(1.25rem,0.9rem+0.8vw,2rem)] text-flare">
            Question {question.index + 1} of {question.total}
          </p>
          <span className="rounded-full bg-white/10 px-3.5 py-1 text-[clamp(0.95rem,0.8rem+0.35vw,1.25rem)] font-semibold text-stage-100">
            {QUESTION_TYPE_HINTS[question.type]}
          </span>
          {question.scored && question.points > 0 ? (
            <span className="text-[clamp(0.95rem,0.8rem+0.35vw,1.25rem)] font-medium text-stage-200">
              Up to {formatNumber(question.points)} points
            </span>
          ) : null}
        </div>
        {answeredCount !== undefined ? (
          <p className="flex items-baseline gap-2 text-[clamp(1rem,0.8rem+0.5vw,1.5rem)] font-semibold text-stage-200">
            <span className="scoreboard text-[1.8em] leading-none text-white">{formatNumber(answeredCount)}</span>
            {playerCount !== undefined ? <span>of {formatNumber(playerCount)} answered</span> : <span>answered</span>}
          </p>
        ) : null}
      </div>

      {notice}

      {/* Prompt + timer */}
      <div className="flex items-start gap-6">
        <h2 id={`q-${question.id}-prompt`} className="min-w-0 flex-1 text-stage-prompt font-bold text-white">
          {question.prompt}
        </h2>
        {timer ? <div className="shrink-0">{timer}</div> : null}
      </div>

      {/* Prompt image: smaller when the answers have pictures too, or once the reveal needs the room. */}
      {question.imageUrl ? (
        <div className="flex min-h-0 justify-center">
          <img
            src={question.imageUrl}
            alt={question.imageAlt}
            className={cx(
              'max-w-full rounded-card object-contain shadow-pop',
              reveal || children ? 'max-h-[clamp(5rem,14vh,12rem)]' : hasOptionImages ? 'max-h-[clamp(6rem,18vh,14rem)]' : 'max-h-[clamp(10rem,45vh,26rem)]',
            )}
          />
        </div>
      ) : null}

      {/* Explanation (reveal) */}
      {reveal?.explanation ? (
        <div className="flex items-start gap-3 rounded-tile bg-white/[0.07] px-5 py-4 text-[clamp(1.05rem,0.85rem+0.5vw,1.5rem)] text-stage-50 ring-1 ring-white/10">
          <IconInfo size={26} className="mt-0.5 shrink-0 text-flare" />
          <p>{reveal.explanation}</p>
        </div>
      ) : null}

      {/* Options */}
      {children ?? (
        <ul aria-label="Answer options" className={cx('mt-auto grid gap-[clamp(0.75rem,1.4vw,1.5rem)] pt-3', layout.cols)}>
          {question.options.map((o, i) => (
            <AnswerTile
              key={o.id}
              as="li"
              option={o}
              index={i}
              state={stateFor(o, i)}
              count={withCounts && counts ? (counts[o.id] ?? 0) : null}
              imageClassName={layout.image}
            />
          ))}
        </ul>
      )}

      {footer ? <div className="pt-2">{footer}</div> : null}
    </section>
  );
}
