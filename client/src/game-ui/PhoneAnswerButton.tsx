/**
 * PhoneAnswerButton — a full-bleed answer button for the player's phone.
 * Put several in a grid that fills the viewport (see PhoneAnswerGrid).
 *
 * - Single-answer questions: tapping submits (plain button).
 * - Multi-select: `multi` + `selected` → toggle semantics (aria-pressed) with a check badge.
 * - After reveal, pass `state` to show correct / incorrect / dimmed.
 */
import type { ReactNode } from 'react';
import type { PublicOption } from '../../../shared/types.ts';
import { cx } from '../ui/cx.ts';
import { IconCheck, IconX } from '../ui/icons.tsx';
import { optionStyle } from './options.ts';
import type { AnswerTileState } from './AnswerTile.tsx';

export interface PhoneAnswerButtonProps {
  option: PublicOption;
  index: number;
  /** Called with the option id on tap. */
  onSelect: (optionId: string) => void;
  /** Selected (multi-select toggle, or the submitted single answer). */
  selected?: boolean;
  /** Toggle semantics for multi-select questions. */
  multi?: boolean;
  disabled?: boolean;
  /** Show the option text under the shape (default true). */
  showText?: boolean;
  /**
   * Show the whole option text instead of clamping it to 3 lines (pair with
   * <PhoneAnswerGrid growToFit> so a long answer makes its row taller instead of overflowing).
   */
  fullText?: boolean;
  /** Review state after reveal. */
  state?: AnswerTileState;
  className?: string;
}

/** Long answers step down in size so they still fit a phone-sized button. */
function textSizeFor(text: string): string {
  if (text.length > 100) return 'text-[0.8125rem] leading-tight';
  if (text.length > 60) return 'text-sm leading-snug';
  return 'text-base leading-snug';
}

export function PhoneAnswerButton({
  option,
  index,
  onSelect,
  selected = false,
  multi = false,
  disabled = false,
  showText = true,
  fullText = false,
  state = 'idle',
  className,
}: PhoneAnswerButtonProps) {
  const s = optionStyle(index);
  const ghost = state === 'dimmed' || state === 'incorrect';
  const hasText = option.text.trim().length > 0;
  const label = hasText ? option.text : option.imageAlt || `Answer ${s.letter}`;

  return (
    <button
      type="button"
      data-option-tile
      onClick={() => onSelect(option.id)}
      disabled={disabled}
      aria-pressed={multi ? selected : undefined}
      className={cx(
        'relative flex h-full min-h-24 w-full min-w-0 flex-col items-center justify-center gap-2 rounded-tile p-3 text-center',
        'transition-[transform,box-shadow,opacity] duration-100',
        ghost ? cx('border-2 bg-stage-800 text-stage-100', s.borderDim) : cx(s.tile, 'shadow-tile'),
        !disabled && !ghost && 'active:translate-y-[2px] active:shadow-tile-pressed',
        disabled && !selected && !ghost && state === 'idle' && 'opacity-60',
        disabled && 'cursor-default',
        selected && 'ring-4 ring-white ring-offset-2 ring-offset-stage-900',
        state === 'correct' && !selected && 'ring-4 ring-good-bright ring-offset-2 ring-offset-stage-900',
        className,
      )}
    >
      {option.imageUrl ? (
        <img
          src={option.imageUrl}
          alt=""
          className={cx('max-h-24 w-full min-h-0 flex-1 rounded-lg object-cover', ghost && 'opacity-60')}
        />
      ) : null}
      <span aria-hidden="true" className={cx('flex items-center gap-2', ghost && s.text)}>
        <s.Icon size={option.imageUrl ? 28 : 44} />
        <span className="scoreboard text-2xl leading-none">{s.letter}</span>
      </span>
      {showText && hasText ? (
        <span aria-hidden="true" className={cx('max-w-full break-words font-semibold', textSizeFor(option.text), !fullText && 'line-clamp-3')}>
          {option.text}
        </span>
      ) : null}
      <span className="sr-only">
        {`Option ${s.letter}: ${label}`}
        {selected && !multi ? ', your answer' : ''}
        {state === 'correct' ? ', correct answer' : state === 'incorrect' ? ', not correct' : ''}
      </span>
      {selected ? <Corner tone="selected">{multi ? 'Selected' : 'Your answer'}</Corner> : null}
      {state === 'correct' ? (
        <Corner tone="correct" position={selected ? 'left' : 'right'}>
          Correct
        </Corner>
      ) : null}
      {state === 'incorrect' && !selected ? <Corner tone="incorrect">Not correct</Corner> : null}
    </button>
  );
}

function Corner({ tone, position = 'right', children }: { tone: 'selected' | 'correct' | 'incorrect'; position?: 'left' | 'right'; children: ReactNode }) {
  return (
    <span
      aria-hidden="true"
      className={cx(
        'absolute top-2 inline-flex h-7 items-center gap-1 rounded-full px-2 text-xs font-bold shadow-sm',
        position === 'right' ? 'right-2' : 'left-2',
        tone === 'incorrect' ? 'bg-stage-700 text-stage-50' : 'bg-white text-ink',
      )}
    >
      {tone === 'incorrect' ? (
        <IconX size={14} strokeWidth={3} className="text-bad-bright" />
      ) : (
        <IconCheck size={14} strokeWidth={3} className={tone === 'correct' ? 'text-good' : 'text-ink'} />
      )}
      {children}
    </span>
  );
}

export interface PhoneAnswerGridProps {
  children: ReactNode;
  /** Number of options (picks 1 or 2 columns). */
  count: number;
  /**
   * Rows never shrink below their content: equal rows while everything fits, otherwise a
   * long answer gets a taller row and the page scrolls (default: rows shrink to the space).
   */
  growToFit?: boolean;
  className?: string;
}

/** Grid that fills the remaining phone viewport with answer buttons. */
export function PhoneAnswerGrid({ children, count, growToFit = false, className }: PhoneAnswerGridProps) {
  return (
    <div
      className={cx(
        'grid flex-1 gap-3',
        growToFit ? 'auto-rows-[minmax(min-content,1fr)]' : 'min-h-0 auto-rows-fr',
        count <= 2 ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-2',
        className,
      )}
    >
      {children}
    </div>
  );
}
