/**
 * AnswerTile — one answer option on the projector / host stage.
 * Shape + letter + text (+ optional image with alt) so colour is never the only cue.
 *
 * States
 *   idle      full colour (question open)
 *   correct   full colour, white ring, "Correct" tag with a check
 *   dimmed    ghosted outline in the option colour (not the answer / de-emphasised)
 *   incorrect ghosted + "Not correct" tag with a cross (e.g. a player's wrong pick)
 */
import type { ElementType } from 'react';
import type { PublicOption } from '../../../shared/types.ts';
import { cx } from '../ui/cx.ts';
import { formatNumber } from '../ui/format.ts';
import { IconCheck, IconX } from '../ui/icons.tsx';
import { optionStyle } from './options.ts';

export type AnswerTileState = 'idle' | 'dimmed' | 'correct' | 'incorrect';

export interface AnswerTileProps {
  option: PublicOption;
  /** 0-based position → colour/shape/letter. */
  index: number;
  state?: AnswerTileState;
  /** Number of players who picked it (shown at reveal). */
  count?: number | null;
  /** 'lg' for projector (default), 'md' for host side panels / previews. */
  size?: 'md' | 'lg';
  /** Element to render (default 'div'; use 'li' inside a list). */
  as?: ElementType;
  /**
   * Max-height class for the option image (lg default: a vh-based cap so a grid of image
   * answers fits the projector). Callers that know the layout pass a tighter/looser cap.
   */
  imageClassName?: string;
  className?: string;
}

/** Default lg image cap: about a fifth of the screen height. */
const LG_IMAGE_MAX = 'max-h-[clamp(5rem,22vh,16rem)]';

export function AnswerTile({ option, index, state = 'idle', count, size = 'lg', as: Tag = 'div', imageClassName, className }: AnswerTileProps) {
  const s = optionStyle(index);
  const ghost = state === 'dimmed' || state === 'incorrect';
  const lg = size === 'lg';
  const hasText = option.text.trim().length > 0;

  return (
    <Tag
      data-option-tile
      className={cx(
        'relative flex min-w-0 flex-col overflow-visible rounded-tile transition-[opacity,background-color,box-shadow] duration-300',
        lg ? 'gap-3 p-4 sm:p-5' : 'gap-2 p-3',
        ghost ? cx('border-2 bg-stage-800/85 text-stage-100', s.borderDim) : cx(s.tile, 'shadow-tile'),
        state === 'correct' && 'ring-4 ring-white ring-offset-4 ring-offset-stage-900',
        className,
      )}
    >
      {option.imageUrl ? (
        <img
          src={option.imageUrl}
          alt={option.imageAlt}
          loading="lazy"
          className={cx(
            'w-full rounded-xl bg-black/10',
            // lg: the whole picture stays visible (contain) inside a height-capped box.
            lg ? cx('aspect-[16/10] object-contain', imageClassName ?? LG_IMAGE_MAX) : cx('aspect-[4/3] object-cover', imageClassName),
            ghost && 'opacity-60',
          )}
        />
      ) : null}
      <div className={cx('flex min-w-0 items-center', lg ? 'gap-4' : 'gap-3')}>
        <span aria-hidden="true" className={cx('flex shrink-0 items-center', lg ? 'gap-2' : 'gap-1.5', ghost && s.text)}>
          <s.Icon size={lg ? 40 : 26} />
          <span className={cx('scoreboard leading-none', lg ? 'text-3xl' : 'text-xl')}>{s.letter}</span>
        </span>
        <span className="sr-only">Option {s.letter}: </span>
        <span
          className={cx(
            'min-w-0 flex-1 break-words font-semibold',
            lg ? 'text-stage-option' : 'text-lg leading-snug',
            !hasText && 'sr-only',
          )}
        >
          {hasText ? option.text : option.imageAlt || 'Image answer'}
        </span>
        {count !== undefined && count !== null ? (
          <span className={cx('scoreboard shrink-0 leading-none', lg ? 'text-5xl' : 'text-2xl')}>
            <span aria-hidden="true">{formatNumber(count)}</span>
            <span className="sr-only">, {count === 1 ? '1 answer' : `${formatNumber(count)} answers`}</span>
          </span>
        ) : null}
      </div>
      {state === 'correct' ? (
        <span
          className={cx(
            'absolute -top-3.5 right-4 inline-flex items-center gap-1.5 rounded-full bg-white font-bold text-ink shadow-pop',
            lg ? 'h-9 px-3.5 text-base' : 'h-7 px-2.5 text-sm',
          )}
        >
          <IconCheck size={lg ? 20 : 16} strokeWidth={3} className="text-good" />
          Correct
        </span>
      ) : null}
      {state === 'incorrect' ? (
        <span
          className={cx(
            'absolute -top-3.5 right-4 inline-flex items-center gap-1.5 rounded-full bg-stage-700 font-bold text-stage-50 ring-1 ring-white/20',
            lg ? 'h-9 px-3.5 text-base' : 'h-7 px-2.5 text-sm',
          )}
        >
          <IconX size={lg ? 18 : 14} strokeWidth={3} className="text-bad-bright" />
          Not correct
        </span>
      ) : null}
    </Tag>
  );
}
