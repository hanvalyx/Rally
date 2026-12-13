/**
 * RevealBars — answer distribution per option after a question closes.
 * Columns use the option colour; identity is carried by shape + letter + option text,
 * the count is a direct label in text ink, and the correct option(s) get a check icon
 * AND the word "Correct" (never colour alone). Non-correct bars recede (lower opacity).
 */
import type { PublicOption } from '../../../shared/types.ts';
import { cx } from '../ui/cx.ts';
import { formatNumber } from '../ui/format.ts';
import { IconCheck } from '../ui/icons.tsx';
import { optionStyle } from './options.ts';

export interface RevealBarsProps {
  options: readonly PublicOption[];
  /** optionId → number of players who picked it (RevealInfo.counts). */
  counts: Record<string, number>;
  /** Correct option ids (RevealInfo.correctOptionIds); empty for polls. */
  correctOptionIds?: readonly string[];
  /** false for polls: nothing is marked correct and no bar recedes. Default true. */
  scored?: boolean;
  /** 'stage' (default) for projector; 'compact' for host panels / phones. */
  size?: 'stage' | 'compact';
  /** Accessible name. Default "How everyone answered". */
  label?: string;
  className?: string;
}

export function RevealBars({
  options,
  counts,
  correctOptionIds = [],
  scored = true,
  size = 'stage',
  label = 'How everyone answered',
  className,
}: RevealBarsProps) {
  const stage = size === 'stage';
  const values = options.map((o) => counts[o.id] ?? 0);
  const max = Math.max(1, ...values);
  const total = values.reduce((a, b) => a + b, 0);
  const correct = new Set(correctOptionIds);

  return (
    <figure className={cx('w-full', className)}>
      <figcaption className="sr-only">{label}</figcaption>
      <ul
        className={cx(
          'grid items-end border-b-2 border-stage-500',
          stage ? 'h-[clamp(12rem,27vh,22rem)] gap-[clamp(0.75rem,1.5vw,1.75rem)] px-2' : 'h-44 gap-2 px-1',
        )}
        style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
      >
        {options.map((o, i) => {
          const s = optionStyle(i);
          const count = values[i];
          const isCorrect = scored && correct.has(o.id);
          const recede = scored && correct.size > 0 && !isCorrect;
          const pct = total > 0 ? Math.round((count / total) * 100) : 0;
          const heightPct = count === 0 ? 0 : Math.max(4, (count / max) * 100);
          const name = o.text.trim() || o.imageAlt || `Answer ${s.letter}`;
          return (
            <li key={o.id} className={cx('flex h-full min-w-0 flex-col', stage ? 'pt-24' : 'pt-14')}>
              <span className="sr-only">
                {`Option ${s.letter}, ${name}: ${count === 1 ? '1 answer' : `${formatNumber(count)} answers`}, ${pct} percent`}
                {isCorrect ? '. Correct answer.' : ''}
              </span>
              {/* Track: the bar grows from the baseline; labels ride directly above the bar. */}
              <span aria-hidden="true" className="relative block w-full flex-1">
                <span className="absolute inset-x-0 bottom-0 flex flex-col" style={{ height: `${heightPct}%` }}>
                  <span className="absolute inset-x-0 bottom-full mb-2 flex flex-col items-center gap-2">
                    {isCorrect ? (
                      <span
                        className={cx(
                          'inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-white font-bold text-ink',
                          stage ? 'h-8 px-3 text-sm' : 'h-6 px-2 text-xs',
                        )}
                      >
                        <IconCheck size={stage ? 16 : 12} strokeWidth={3} className="text-good" />
                        Correct
                      </span>
                    ) : null}
                    <span
                      className={cx(
                        'scoreboard leading-none',
                        stage ? 'text-[clamp(1.75rem,1rem+1.6vw,3.25rem)]' : 'text-xl',
                        recede ? 'text-stage-200' : 'text-white',
                      )}
                    >
                      {formatNumber(count)}
                    </span>
                  </span>
                  <span
                    className={cx(
                      'block w-full flex-1 origin-bottom rounded-t-[10px] motion-safe:animate-rise',
                      s.bg,
                      recede && 'opacity-45',
                      isCorrect && 'outline-4 outline-offset-0 outline-white',
                    )}
                    style={{ animationDelay: `${i * 70}ms` }}
                  />
                </span>
              </span>
            </li>
          );
        })}
      </ul>
      {/* Axis labels: shape + letter (+ text on the stage) under each column. */}
      <div
        aria-hidden="true"
        className={cx('mt-3 grid', stage ? 'gap-[clamp(0.75rem,1.5vw,1.75rem)] px-2' : 'gap-2 px-1')}
        style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
      >
        {options.map((o, i) => {
          const s = optionStyle(i);
          const recede = scored && correct.size > 0 && !correct.has(o.id);
          return (
            <div key={o.id} className={cx('flex min-w-0 flex-col items-center gap-1 text-center', recede && 'opacity-70')}>
              <span className={cx('flex items-center gap-1.5', s.text)}>
                <s.Icon size={stage ? 30 : 20} />
                <span className={cx('scoreboard leading-none text-white', stage ? 'text-2xl' : 'text-base')}>{s.letter}</span>
              </span>
              {/* Legible from the back of the room (≥ 24px at 1080p). */}
              {stage && o.text.trim() ? (
                <span className="line-clamp-2 max-w-full break-words text-[clamp(1.1rem,0.6rem+0.9vw,1.75rem)] font-semibold leading-tight text-stage-100">
                  {o.text}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
    </figure>
  );
}
