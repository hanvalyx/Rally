/**
 * PlayerStatusBar — the slim bar at the top of a player's phone: who you are,
 * your rank and your score (plus optional question progress).
 */
import type { ReactNode } from 'react';
import { cx } from '../ui/cx.ts';
import { formatNumber, formatOrdinal } from '../ui/format.ts';
import { Avatar } from '../ui/Avatar.tsx';

export interface PlayerStatusBarProps {
  nickname: string;
  /** Seed for the avatar colour (player id). */
  playerId?: string;
  score: number;
  /** Competition rank, null before the first leaderboard. */
  rank?: number | null;
  playerCount?: number;
  /** e.g. "Question 3 of 10". */
  progress?: ReactNode;
  className?: string;
}

export function PlayerStatusBar({ nickname, playerId, score, rank, playerCount, progress, className }: PlayerStatusBarProps) {
  return (
    <div
      role="group"
      aria-label="Your status"
      className={cx(
        'flex min-h-14 items-center gap-3 border-b border-white/10 bg-stage-950/60 px-4 py-2 backdrop-blur',
        'pt-[max(0.5rem,env(safe-area-inset-top))]',
        className,
      )}
    >
      <Avatar name={nickname} id={playerId ?? nickname} size="sm" decorative />
      <div className="flex min-w-0 flex-1 flex-col leading-tight">
        <span className="truncate font-bold text-white">{nickname}</span>
        {progress ? <span className="truncate text-xs font-medium text-stage-200">{progress}</span> : null}
      </div>
      {rank ? (
        <div className="flex flex-col items-end leading-tight">
          <span className="text-xs font-medium text-stage-200">Rank</span>
          <span className="scoreboard text-lg text-white">
            {formatOrdinal(rank)}
            {playerCount ? <span className="font-sans text-xs font-medium text-stage-200"> of {playerCount}</span> : null}
          </span>
        </div>
      ) : null}
      <div className="flex flex-col items-end rounded-xl bg-flare px-3 py-1 leading-tight text-ink">
        <span className="text-xs font-semibold">Score</span>
        <span className="scoreboard text-lg">{formatNumber(score)}</span>
      </div>
    </div>
  );
}
