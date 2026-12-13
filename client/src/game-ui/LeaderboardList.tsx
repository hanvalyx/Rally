/**
 * LeaderboardList — ranked standings after every question.
 * Rank (with "Tied" when shared), nickname, points from the last question, movement
 * since the previous question (▲/▼ + screen-reader text), and the cumulative score.
 * Optionally highlights one player ("You").
 */
import type { LeaderboardEntry } from '../../../shared/types.ts';
import { cx } from '../ui/cx.ts';
import { formatNumber } from '../ui/format.ts';

export interface LeaderboardListProps {
  entries: readonly LeaderboardEntry[];
  /** Player to highlight (phones: the current player). */
  highlightPlayerId?: string | null;
  /** Show "+850" from the last question (default true). */
  showLastPoints?: boolean;
  /** Show ▲▼ movement (default true). */
  showMovement?: boolean;
  /** Only render the first N entries. */
  limit?: number;
  /** 'stage' projector rows (default), 'phone' medium rows, 'compact' dense host table. */
  size?: 'stage' | 'phone' | 'compact';
  /** Accessible name for the list. Default "Leaderboard". */
  label?: string;
  /** Shown when there are no entries. */
  emptyMessage?: string;
  /** Stagger rows in once on mount (default true; off under reduced motion). */
  animate?: boolean;
  className?: string;
}

export interface Movement {
  kind: 'up' | 'down' | 'same' | 'new';
  places: number;
}

/** Movement since the previous question (null previousRank = new on the board). */
export function movementOf(entry: Pick<LeaderboardEntry, 'rank' | 'previousRank'>): Movement {
  if (entry.previousRank === null) return { kind: 'new', places: 0 };
  const diff = entry.previousRank - entry.rank;
  if (diff > 0) return { kind: 'up', places: diff };
  if (diff < 0) return { kind: 'down', places: -diff };
  return { kind: 'same', places: 0 };
}

function movementText(m: Movement): string {
  switch (m.kind) {
    case 'up':
      return `up ${m.places} ${m.places === 1 ? 'place' : 'places'}`;
    case 'down':
      return `down ${m.places} ${m.places === 1 ? 'place' : 'places'}`;
    case 'new':
      return 'new on the board';
    default:
      return 'no change';
  }
}

/*
 * Stage rows are sized from the viewport height as well as the width (and set their own
 * line-height), so ten rows plus the heading fit a 1080p or 768p projector without
 * scrolling; "Tied" sits next to the rank instead of on a second line.
 */
const SIZE = {
  stage: {
    list: 'gap-[clamp(0.25rem,0.7vh,0.5rem)]',
    row: 'min-h-[clamp(2.5rem,5.6vh,4rem)] gap-4 px-5 py-[clamp(0.25rem,0.6vh,0.5rem)] leading-tight text-[clamp(1.05rem,0.5rem+0.55vw+1.05vh,2rem)]',
    rank: 'w-[3.4em] items-baseline gap-1.5',
    rankNumber: 'text-[1.15em]',
    points: 'text-[0.75em]',
    move: 'w-[3.2em] text-[0.7em]',
    score: 'text-[1.15em]',
  },
  phone: {
    list: 'gap-2',
    row: 'min-h-14 gap-3 px-4 py-2.5 text-base',
    rank: 'w-10 flex-col items-start text-xl',
    rankNumber: '',
    points: 'text-sm',
    move: 'w-12 text-sm',
    score: 'text-xl',
  },
  compact: {
    list: 'gap-2',
    row: 'min-h-11 gap-3 px-3 py-1.5 text-sm',
    rank: 'w-9 flex-col items-start text-base',
    rankNumber: '',
    points: 'text-xs',
    move: 'w-12 text-xs',
    score: 'text-base',
  },
} as const;

export function LeaderboardList({
  entries,
  highlightPlayerId,
  showLastPoints = true,
  showMovement = true,
  limit,
  size = 'stage',
  label = 'Leaderboard',
  emptyMessage = 'No scores yet',
  animate = true,
  className,
}: LeaderboardListProps) {
  const rows = limit ? entries.slice(0, limit) : entries;
  const sz = SIZE[size];
  const rankCounts = new Map<number, number>();
  for (const e of entries) rankCounts.set(e.rank, (rankCounts.get(e.rank) ?? 0) + 1);

  if (rows.length === 0) {
    return <p className={cx('rounded-tile bg-stage-800/70 px-5 py-6 text-center text-stage-200', className)}>{emptyMessage}</p>;
  }

  return (
    <ol aria-label={label} className={cx('flex flex-col', sz.list, className)}>
      {rows.map((e, i) => {
        const me = highlightPlayerId != null && e.playerId === highlightPlayerId;
        const tied = (rankCounts.get(e.rank) ?? 0) > 1;
        const m = movementOf(e);
        return (
          <li
            key={e.playerId}
            className={cx(
              'flex items-center rounded-tile',
              sz.row,
              me ? 'bg-flare text-ink shadow-key-stage' : 'bg-stage-800/90 text-white ring-1 ring-white/[0.07]',
              animate && 'motion-safe:animate-slide-up',
            )}
            style={animate ? { animationDelay: `${Math.min(i, 12) * 55}ms` } : undefined}
          >
            {/* Rank */}
            <span className={cx('flex shrink-0 leading-none', sz.rank)}>
              <span className={cx('scoreboard', sz.rankNumber)}>
                <span className="sr-only">Rank </span>
                {e.rank}
              </span>
              {tied ? (
                <span className={cx(size === 'stage' ? 'text-[0.6em]' : 'mt-0.5 text-[0.55em]', 'font-bold', me ? 'text-ink' : 'text-stage-200')}>Tied</span>
              ) : null}
            </span>

            {/* Nickname */}
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <span className="truncate font-semibold">{e.nickname}</span>
              {me ? (
                <span className="shrink-0 rounded-full bg-ink px-2 py-0.5 text-[0.65em] font-bold text-flare">You</span>
              ) : null}
            </span>

            {/* Last question points */}
            {showLastPoints ? (
              <span className={cx('shrink-0 font-semibold tabular-nums', sz.points, me ? 'text-ink' : e.lastPoints > 0 ? 'text-good-bright' : 'text-stage-300')}>
                <span className="sr-only">, last question </span>+{formatNumber(e.lastPoints)}
                <span className="sr-only"> points</span>
              </span>
            ) : null}

            {/* Movement */}
            {showMovement ? (
              <span className={cx('flex shrink-0 items-center justify-end gap-0.5 font-bold tabular-nums', sz.move)}>
                <span className="sr-only">, {movementText(m)}</span>
                <span aria-hidden="true" className={movementClass(m, me)}>
                  {m.kind === 'up' ? `▲${m.places}` : m.kind === 'down' ? `▼${m.places}` : m.kind === 'new' ? 'New' : '–'}
                </span>
              </span>
            ) : null}

            {/* Score */}
            <span className={cx('scoreboard shrink-0 text-right', sz.score)}>
              <span className="sr-only">, total </span>
              {formatNumber(e.score)}
              <span className="sr-only"> points</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function movementClass(m: Movement, me: boolean): string {
  if (me) return 'text-ink';
  switch (m.kind) {
    case 'up':
      return 'text-good-bright';
    case 'down':
      return 'text-bad-bright';
    case 'new':
      return 'text-flare';
    default:
      return 'text-stage-300';
  }
}
