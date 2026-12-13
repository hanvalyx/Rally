/**
 * OptionChip — a compact, NON-interactive answer option (shape + letter + text) for
 * review screens on phones and stage side panels: "Your answer", "Correct answer".
 * Optional tag on the right ("Correct" / "Your answer" / "Not correct") with an icon,
 * so status is never carried by colour alone.
 */
import type { PublicOption } from '../../../../../shared/types.ts';
import { optionStyle } from '../../../game-ui/index.ts';
import { cx, IconCheck, IconX } from '../../../ui/index.ts';

export type OptionChipTag = 'correct' | 'incorrect' | 'mine' | null;

export interface OptionChipProps {
  option: PublicOption;
  index: number;
  tag?: OptionChipTag;
  /** Ghosted look (e.g. a wrong pick). */
  dim?: boolean;
  as?: 'div' | 'li';
  className?: string;
}

export function OptionChip({ option, index, tag = null, dim = false, as: Tag = 'div', className }: OptionChipProps) {
  const s = optionStyle(index);
  const text = option.text.trim() || option.imageAlt || `Answer ${s.letter}`;
  return (
    <Tag
      className={cx(
        'flex min-h-14 min-w-0 items-center gap-3 rounded-tile px-3.5 py-2.5',
        dim ? cx('border-2 bg-stage-800 text-stage-100', s.borderDim) : cx(s.tile, 'shadow-tile'),
        className,
      )}
    >
      <span aria-hidden="true" className={cx('flex shrink-0 items-center gap-1.5', dim && s.text)}>
        <s.Icon size={26} />
        <span className="scoreboard text-xl leading-none">{s.letter}</span>
      </span>
      {option.imageUrl ? <img src={option.imageUrl} alt="" className="h-10 w-10 shrink-0 rounded-lg object-cover" /> : null}
      <span className="min-w-0 flex-1 break-words text-base font-semibold leading-snug">
        <span className="sr-only">Option {s.letter}: </span>
        {text}
      </span>
      {tag ? <ChipTag tag={tag} /> : null}
    </Tag>
  );
}

function ChipTag({ tag }: { tag: Exclude<OptionChipTag, null> }) {
  const label = tag === 'correct' ? 'Correct' : tag === 'incorrect' ? 'Not correct' : 'Your answer';
  return (
    <span
      className={cx(
        'inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2 text-xs font-bold',
        tag === 'incorrect' ? 'bg-stage-700 text-stage-50' : 'bg-white text-ink',
      )}
    >
      {tag === 'incorrect' ? (
        <IconX size={14} strokeWidth={3} className="text-bad-bright" />
      ) : (
        <IconCheck size={14} strokeWidth={3} className={tag === 'correct' ? 'text-good' : 'text-ink'} />
      )}
      {label}
    </span>
  );
}
