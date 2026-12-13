/**
 * Host roster views.
 *   <LobbyRoster>  — big name chips on the projected lobby, each with a remove button.
 *   <RosterDialog> — full player list during the game (connection, answered, score, remove).
 * Removing always goes through the caller's confirm step (onKick).
 */
import type { Ref } from 'react';
import type { GamePhase, RosterPlayer } from '../../../../../shared/types.ts';
import { Badge, cx, Dialog, EmptyState, formatNumber, IconButton, IconLock, IconUsers, IconWifiOff, IconX, pluralize } from '../../../ui/index.ts';

export interface LobbyRosterProps {
  roster: RosterPlayer[];
  locked: boolean;
  onKick: (player: RosterPlayer) => void;
  /** Disable remove buttons (e.g. while offline). */
  disabled?: boolean;
  /**
   * Gets the (programmatically focusable) "Players" heading — where focus goes after a
   * removal takes the focused Remove button away, instead of <body> (where Space would
   * start the game).
   */
  headingRef?: Ref<HTMLHeadingElement>;
}

export function LobbyRoster({ roster, locked, onKick, disabled, headingRef }: LobbyRosterProps) {
  return (
    <section aria-labelledby="lobby-roster-heading" className="flex flex-col gap-5 rounded-sheet bg-stage-800/60 p-6 ring-1 ring-white/10 sm:p-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2
          ref={headingRef}
          id="lobby-roster-heading"
          tabIndex={-1}
          className="flex items-baseline gap-3 type-display font-bold text-[clamp(1.5rem,1rem+1vw,2.25rem)] text-white"
        >
          Players
          <span className="scoreboard text-[1.2em] leading-none text-flare">{formatNumber(roster.length)}</span>
        </h2>
        {locked ? (
          <Badge tone="warning" size="md" icon={<IconLock size={14} />}>
            Joining locked
          </Badge>
        ) : null}
      </div>
      {roster.length === 0 ? (
        <p className="flex items-center gap-3 text-[clamp(1.1rem,0.9rem+0.5vw,1.5rem)] text-stage-200">
          <IconUsers size={28} className="shrink-0 text-stage-300" />
          Waiting for players to join… names appear here as people arrive.
        </p>
      ) : (
        <ul aria-label="Players in the lobby" className="flex flex-wrap gap-3">
          {roster.map((p) => (
            <li
              key={p.playerId}
              className={cx(
                'inline-flex max-w-full items-center gap-1 rounded-full bg-stage-700 py-1 pl-5 pr-1 text-[clamp(1.1rem,0.9rem+0.5vw,1.6rem)] font-semibold text-white ring-1 ring-white/10',
                'motion-safe:animate-pop-in',
              )}
            >
              <span className={cx('truncate', !p.connected && 'text-stage-300')}>{p.nickname}</span>
              {!p.connected ? (
                <span className="inline-flex items-center gap-1 pl-1 text-sm font-medium text-stage-300">
                  <IconWifiOff size={16} />
                  <span className="sr-only">(</span>offline<span className="sr-only">)</span>
                </span>
              ) : null}
              <IconButton
                size="sm"
                label={`Remove ${p.nickname}`}
                icon={<IconX size={18} />}
                onClick={() => onKick(p)}
                disabled={disabled}
                className="ml-1 rounded-full!"
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export interface RosterDialogProps {
  open: boolean;
  onClose: () => void;
  roster: RosterPlayer[];
  phase: GamePhase;
  /** Show the answered / thinking column (question open, or paused mid-question). */
  showAnswered: boolean;
  onKick: (player: RosterPlayer) => void;
  disabled?: boolean;
}

export function RosterDialog({ open, onClose, roster, phase, showAnswered, onKick, disabled }: RosterDialogProps) {
  const online = roster.filter((p) => p.connected).length;
  const canKick = phase !== 'FINISHED' && phase !== 'CANCELLED';
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title="Players"
      description={`${pluralize(roster.length, 'player')} · ${formatNumber(online)} connected`}
    >
      {roster.length === 0 ? (
        <EmptyState title="No players yet" description="Share the PIN or QR code so people can join." headingLevel="h3" />
      ) : (
        <div className="max-h-[60vh] overflow-y-auto rounded-control border border-line">
          <table className="w-full border-collapse text-left text-[0.9375rem]">
            <caption className="sr-only">Players in this game</caption>
            <thead className="sticky top-0 bg-paper text-sm text-ink-muted">
              <tr>
                <th scope="col" className="px-3 py-2 font-semibold">Nickname</th>
                <th scope="col" className="px-3 py-2 font-semibold">Status</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Score</th>
                {canKick ? (
                  <th scope="col" className="px-3 py-2">
                    <span className="sr-only">Actions</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {roster.map((p) => (
                <tr key={p.playerId} className="border-t border-line">
                  <th scope="row" className="max-w-[14rem] truncate px-3 py-2 font-semibold text-ink">
                    {p.nickname}
                  </th>
                  <td className="px-3 py-2">
                    <span className="flex flex-wrap gap-1.5">
                      {p.connected ? (
                        <Badge tone="success" dot>
                          Connected
                        </Badge>
                      ) : (
                        <Badge tone="neutral" icon={<IconWifiOff size={12} />}>
                          Offline
                        </Badge>
                      )}
                      {showAnswered ? (
                        p.answered ? (
                          <Badge tone="info">Answered</Badge>
                        ) : (
                          <Badge tone="outline">Thinking</Badge>
                        )
                      ) : null}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right font-semibold tabular-nums text-ink">{formatNumber(p.score)}</td>
                  {canKick ? (
                    <td className="px-2 py-1 text-right">
                      <IconButton size="sm" label={`Remove ${p.nickname}`} icon={<IconX size={18} />} onClick={() => onKick(p)} disabled={disabled} />
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Dialog>
  );
}
