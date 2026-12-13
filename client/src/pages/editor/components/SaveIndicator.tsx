/**
 * Quiz-level save status for the editor top bar:
 *   Saving… / All changes saved / Offline — retrying / Conflict / Couldn’t save
 * plus a "Live updates paused" chip while the realtime socket is reconnecting.
 * Only meaningful changes (offline, conflict, error, recovery) are announced to screen readers.
 */
import { useEffect, useRef, useState } from 'react';
import { cx, IconAlert, IconCheck, IconWifiOff, Spinner } from '../../../ui/index.ts';
import type { SaveStatus, SocketState } from '../syncEngine.ts';

const LABELS: Record<SaveStatus, string> = {
  saved: 'All changes saved',
  saving: 'Saving…',
  offline: 'Offline — retrying',
  conflict: 'Conflict',
  error: 'Couldn’t save',
};

const PROBLEMS: readonly SaveStatus[] = ['offline', 'conflict', 'error'];

export interface SaveIndicatorProps {
  status: SaveStatus;
  socket: SocketState;
  /** Retry failed / backed-off saves now. */
  onRetry: () => void;
  /** Open the conflict decision dialog. */
  onShowConflict: () => void;
}

export function SaveIndicator({ status, socket, onRetry, onShowConflict }: SaveIndicatorProps) {
  const [announcement, setAnnouncement] = useState('');
  const prev = useRef(status);

  useEffect(() => {
    const was = prev.current;
    prev.current = status;
    if (was === status) return;
    if (status === 'offline') setAnnouncement('You’re offline. Changes will save when the connection is back.');
    else if (status === 'conflict') setAnnouncement('Editing conflict. Someone else changed a question you edited.');
    else if (status === 'error') setAnnouncement('Some changes couldn’t be saved.');
    else if (status === 'saved' && PROBLEMS.includes(was)) setAnnouncement('All changes saved.');
  }, [status]);

  const icon =
    status === 'saving' ? (
      <Spinner size={16} />
    ) : status === 'saved' ? (
      <IconCheck size={18} className="text-good" />
    ) : status === 'offline' ? (
      <IconWifiOff size={18} className="text-warn" />
    ) : (
      <IconAlert size={18} className="text-bad" />
    );

  const label = (
    <>
      {icon}
      <span className="hidden whitespace-nowrap lg:inline">{LABELS[status]}</span>
      <span className="sr-only lg:hidden">{LABELS[status]}</span>
    </>
  );

  const pill = 'inline-flex min-h-10 items-center gap-2 rounded-full px-3 text-sm font-semibold';

  return (
    <div className="flex items-center gap-2">
      {status === 'conflict' ? (
        <button
          type="button"
          onClick={onShowConflict}
          className={cx(pill, 'bg-bad-soft text-bad hover:bg-bad-soft/70')}
          title="Resolve the editing conflict"
        >
          {label}
        </button>
      ) : status === 'error' || status === 'offline' ? (
        <button
          type="button"
          onClick={onRetry}
          className={cx(pill, status === 'error' ? 'bg-bad-soft text-bad' : 'bg-warn-soft text-warn', 'hover:brightness-95')}
          title="Retry saving now"
        >
          {label}
          <span className="hidden text-xs font-bold underline underline-offset-2 xl:inline">Retry now</span>
        </button>
      ) : (
        <span className={cx(pill, 'text-ink-muted')} title={LABELS[status]}>
          {label}
        </span>
      )}
      {socket === 'reconnecting' ? (
        <span className={cx(pill, 'bg-stage-100 text-ink-muted')} title="Reconnecting — you won’t see co-editors’ changes until it’s back">
          <IconWifiOff size={16} />
          <span className="hidden xl:inline">Live updates paused</span>
          <span className="sr-only xl:hidden">Live updates paused</span>
        </span>
      ) : null}
      <span className="sr-only" role="status" aria-live="polite">
        {announcement}
      </span>
    </div>
  );
}
