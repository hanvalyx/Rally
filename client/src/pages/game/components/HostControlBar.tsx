/**
 * Presenter control bar for the host page. The host page is projected as-is, so the
 * controls live in a separate bar pinned to the bottom that can be collapsed to a small
 * "Show controls" pill, leaving a clean stage. Space / Enter runs the primary action
 * (see usePrimaryShortcut); the hint next to the primary button says so.
 */
import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react';
import type { HostView } from '../../../../../shared/types.ts';
import type { GameConnectionStatus, HostAction } from '../../../lib/gameClient.ts';
import {
  Badge,
  Button,
  cx,
  IconChevronDown,
  IconChevronUp,
  IconCopy,
  IconMonitor,
  IconPause,
  IconPlay,
  IconStop,
  IconTrophy,
  IconUsers,
  IconChevronRight,
  IconEye,
  IconLock,
  Switch,
  pluralize,
} from '../../../ui/index.ts';
import { IconFullscreen, IconFullscreenExit, IconKeyboard } from './icons.tsx';
import type { FullscreenState } from './hooks.ts';

export interface PrimaryAction {
  label: string;
  /** host:action to send; omit for navigation (`to`) or a disabled placeholder. */
  action?: HostAction;
  /** Client route to open instead of an action (e.g. results). */
  to?: string;
  disabled?: boolean;
  /** Shown under the button when disabled. */
  disabledReason?: string;
  icon?: ReactNode;
}

const PHASE_LABEL: Record<HostView['phase'], string> = {
  LOBBY: 'Lobby',
  COUNTDOWN: 'Get ready',
  QUESTION_OPEN: 'Question open',
  ANSWER_LOCKED: "Time's up",
  REVEAL: 'Answer revealed',
  LEADERBOARD: 'Leaderboard',
  PAUSED: 'Paused',
  FINISHED: 'Finished',
  CANCELLED: 'Ended',
};

export function isLastQuestion(view: Pick<HostView, 'questionIndex' | 'totalQuestions'>): boolean {
  return view.questionIndex >= view.totalQuestions - 1;
}

/** The single "what's next" action for each phase (also bound to Space / Enter). */
export function hostPrimaryAction(view: HostView): PrimaryAction | null {
  const results = `/results/${encodeURIComponent(view.sessionId)}`;
  switch (view.phase) {
    case 'LOBBY':
      return {
        label: 'Start game',
        action: 'start',
        disabled: view.playerCount === 0,
        disabledReason: 'Waiting for the first player',
        icon: <IconPlay size={20} />,
      };
    case 'COUNTDOWN':
      return null;
    case 'QUESTION_OPEN':
      return { label: 'Close now', action: 'close', icon: <IconLock size={20} /> };
    case 'PAUSED':
      return { label: 'Resume', action: 'resume', icon: <IconPlay size={20} /> };
    case 'ANSWER_LOCKED':
      return { label: 'Revealing…', disabled: true };
    case 'REVEAL':
      return { label: 'Show leaderboard', action: 'show_leaderboard', icon: <IconChevronRight size={20} /> };
    case 'LEADERBOARD':
      return isLastQuestion(view)
        ? { label: 'Show podium', action: 'finish', icon: <IconTrophy size={20} /> }
        : { label: 'Next question', action: 'next', icon: <IconChevronRight size={20} /> };
    case 'FINISHED':
    case 'CANCELLED':
      return { label: 'View results', to: results, icon: <IconEye size={20} /> };
    default:
      return null;
  }
}

export interface HostControlBarProps {
  view: HostView;
  status: GameConnectionStatus;
  primary: PrimaryAction | null;
  /** Action currently waiting for its ack (disables the bar). */
  pending: HostAction | null;
  onAction: (action: HostAction) => void;
  onPrimary: () => void;
  onRequestEndGame: () => void;
  onRequestFinishEarly: () => void;
  onToggleLock: (locked: boolean) => void;
  lockPending: boolean;
  onOpenRoster: () => void;
  onCopyJoinLink: () => void;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  fullscreen: FullscreenState;
}

export function HostControlBar({
  view,
  status,
  primary,
  pending,
  onAction,
  onPrimary,
  onRequestEndGame,
  onRequestFinishEarly,
  onToggleLock,
  lockPending,
  onOpenRoster,
  onCopyJoinLink,
  collapsed,
  onCollapsedChange,
  fullscreen,
}: HostControlBarProps) {
  const offline = status !== 'online';
  const busy = pending !== null;
  const terminal = view.phase === 'FINISHED' || view.phase === 'CANCELLED';
  const displayHref = `/display/${encodeURIComponent(view.sessionId)}`;
  const canPause = view.phase === 'COUNTDOWN' || view.phase === 'QUESTION_OPEN';
  const canFinishEarly = view.phase === 'LEADERBOARD' && !isLastQuestion(view);
  const primaryDisabled = !primary || !!primary.disabled || (!!primary.action && (offline || busy));

  // The Hide / Show controls toggle unmounts itself, so put focus somewhere sensible
  // afterwards (never lost on <body>): keyboard users land on the other toggle; after a
  // mouse click the stage gets focus, so Space runs the primary action as the hint says.
  const showRef = useRef<HTMLButtonElement>(null);
  const hideRef = useRef<HTMLButtonElement>(null);
  const toggledBy = useRef<'keyboard' | 'pointer' | null>(null);
  const toggle = (next: boolean, e: MouseEvent) => {
    toggledBy.current = e.detail === 0 ? 'keyboard' : 'pointer';
    onCollapsedChange(next);
  };
  useEffect(() => {
    const how = toggledBy.current;
    toggledBy.current = null;
    if (!how) return;
    if (how === 'keyboard') (collapsed ? showRef : hideRef).current?.focus();
    else document.getElementById('main')?.focus({ preventScroll: true });
  }, [collapsed]);

  if (collapsed) {
    return (
      <div className="fixed bottom-4 right-4 z-30 flex items-center gap-2">
        {primary && !primaryDisabled ? (
          <span className="hidden items-center gap-1.5 rounded-full bg-stage-950/80 px-3 py-1.5 text-xs font-semibold text-stage-200 ring-1 ring-white/10 sm:inline-flex">
            <IconKeyboard size={14} />
            Space: {primary.label}
          </span>
        ) : null}
        <Button ref={showRef} size="sm" variant="secondary" icon={<IconChevronUp size={18} />} onClick={(e) => toggle(false, e)} aria-expanded={false}>
          Show controls
        </Button>
      </div>
    );
  }

  const primaryButton = primary ? (
    primary.to ? (
      <Button to={primary.to} variant="primary" size="lg" icon={primary.icon}>
        {primary.label}
      </Button>
    ) : (
      <Button
        variant="primary"
        size="lg"
        icon={primary.icon}
        onClick={onPrimary}
        disabled={primaryDisabled}
        loading={!!primary.action && pending === primary.action}
        aria-keyshortcuts="Space Enter"
      >
        {primary.label}
      </Button>
    )
  ) : null;

  return (
    <aside
      id="host-controls"
      aria-label="Presenter controls"
      className="sticky bottom-0 z-30 border-t border-white/10 bg-stage-950/92 pb-[env(safe-area-inset-bottom)] backdrop-blur-md"
    >
      <div className="mx-auto flex max-w-[110rem] flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3 sm:px-6">
        {/* Status + utilities */}
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Badge tone={view.phase === 'PAUSED' ? 'warning' : terminal ? 'neutral' : 'brand'} size="md" icon={view.phase === 'PAUSED' ? <IconPause size={12} /> : undefined}>
            {PHASE_LABEL[view.phase]}
            {view.phase !== 'LOBBY' && !terminal && view.totalQuestions > 0 ? ` · Q${view.questionIndex + 1}/${view.totalQuestions}` : ''}
          </Badge>
          {offline ? (
            <Badge tone="danger" size="md" dot>
              {status === 'offline' ? 'Offline' : status === 'unreachable' ? "Can't reach server" : 'Reconnecting'}
            </Badge>
          ) : null}
          <Button size="sm" variant="ghost" icon={<IconUsers size={18} />} onClick={onOpenRoster}>
            {pluralize(view.playerCount, 'player')}
          </Button>
          {!terminal ? (
            <Button size="sm" variant="ghost" icon={<IconCopy size={18} />} onClick={onCopyJoinLink}>
              Copy join link
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" icon={<IconMonitor size={18} />} href={displayHref} target="_blank" rel="noopener">
            Projector view
            <span className="sr-only"> (opens in a new window)</span>
          </Button>
          {fullscreen.supported ? (
            <Button
              size="sm"
              variant="ghost"
              icon={fullscreen.active ? <IconFullscreenExit size={18} /> : <IconFullscreen size={18} />}
              onClick={fullscreen.toggle}
            >
              {fullscreen.active ? 'Exit full screen' : 'Full screen'}
            </Button>
          ) : null}
          {!terminal ? (
            <Button size="sm" variant="ghost" icon={<IconStop size={16} />} onClick={onRequestEndGame} disabled={offline || busy} className="text-bad-bright!">
              End game
            </Button>
          ) : null}
        </div>

        {/* Phase controls */}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-3">
          {view.phase === 'LOBBY' ? (
            <Switch
              checked={view.joinLocked}
              onChange={onToggleLock}
              disabled={offline || lockPending}
              label="Lock joining"
              labelPosition="end"
              className="pr-2"
            />
          ) : null}
          {canPause ? (
            <Button variant="secondary" icon={<IconPause size={18} />} onClick={() => onAction('pause')} disabled={offline || busy} loading={pending === 'pause'}>
              Pause
            </Button>
          ) : null}
          {canFinishEarly ? (
            <Button variant="secondary" icon={<IconTrophy size={18} />} onClick={onRequestFinishEarly} disabled={offline || busy}>
              End early &amp; show podium
            </Button>
          ) : null}
          {primary ? (
            <div className="flex flex-col items-end gap-1">
              {primaryButton}
              <span className={cx('flex items-center gap-1.5 text-xs font-medium', primary.disabled && primary.disabledReason ? 'text-flare' : 'text-stage-300')} aria-hidden={!primary.disabled || undefined}>
                {primary.disabled && primary.disabledReason ? (
                  primary.disabledReason
                ) : primary.action || primary.to ? (
                  <>
                    <IconKeyboard size={14} />
                    Press <kbd className="rounded border border-stage-500 bg-stage-800 px-1.5 font-sans text-[0.7rem] text-white">Space</kbd>
                  </>
                ) : null}
              </span>
            </div>
          ) : null}
          <Button
            ref={hideRef}
            size="sm"
            variant="ghost"
            icon={<IconChevronDown size={18} />}
            onClick={(e) => toggle(true, e)}
            aria-expanded={true}
          >
            Hide
            <span className="sr-only"> presenter controls</span>
          </Button>
        </div>
      </div>
    </aside>
  );
}
