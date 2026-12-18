/**
 * Presenter control bar for the host page. The host page is projected as-is, so the
 * controls live in a separate bar pinned to the bottom that can be collapsed to a small
 * "Show controls" pill, leaving a clean stage. Space / Enter runs the primary action
 * (see usePrimaryShortcut); the hint next to the primary button says so.
 *
 * "Santa mode" (in the utilities; Christmas theme only) opens SantaModeDialog: the projector's
 * cartoon Santa (lobby banner + final podium) can wear the host's own face. The host picks a
 * photo; it is shrunk and kept in this browser's localStorage only (lib/santaPhoto.ts): never
 * uploaded, never shown on players' phones. In the classic theme there is no Santa, so the button
 * is hidden; a saved photo stays in localStorage untouched for the next Christmas game.
 *
 * "Edit cast" (Christmas theme, lobby only — where the cast is shown) opens /cast in a new tab: the host's
 * Christmas cast editor (pages/cast/CastPage.tsx). Saving there pushes the new characters to this lobby.
 *
 * Sound (optional `sound` prop, from useGameAudio): a one-click "Sound" on/off toggle (speaker icon only
 * below 2xl) and a small button opening the volume slider in a popover, in the utilities (both themes),
 * saved in localStorage 'rally:sound'. Compact on purpose, so the bar keeps one row on laptop screens.
 * While the browser still blocks audio, a "Click to enable sound" chip shows here, also when the bar is
 * collapsed.
 */
import { useEffect, useId, useRef, useState, type ChangeEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import type { HostView } from '../../../../../shared/types.ts';
import type { GameConnectionStatus, HostAction } from '../../../lib/gameClient.ts';
import { useTheme } from '../../../lib/theme.tsx';
import {
  clearSantaPhoto,
  saveSantaAdjust,
  saveSantaPhoto,
  SantaPhotoError,
  SANTA_OFFSET_MAX,
  SANTA_OFFSET_MIN,
  SANTA_ZOOM_MAX,
  SANTA_ZOOM_MIN,
  useSantaPhoto,
  type SantaAdjust,
  type SantaPhoto,
} from '../../../lib/santaPhoto.ts';
import { SantaHost } from '../../../game-ui/SantaHost.tsx';
import { SoundControls, SoundUnlockChip } from '../../../audio/SoundControls.tsx';
import type { GameAudioControls } from '../../../audio/useGameAudio.ts';
import type { IconProps } from '../../../ui/icons.tsx';
import {
  Badge,
  Button,
  buttonClasses,
  cx,
  Dialog,
  IconAlert,
  IconEdit,
  IconImage,
  IconTrash,
  Spinner,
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
  /** Music + sound effects controls (useGameAudio). Omit to show no sound controls. */
  sound?: GameAudioControls;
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
  sound,
}: HostControlBarProps) {
  const offline = status !== 'online';
  const busy = pending !== null;
  const terminal = view.phase === 'FINISHED' || view.phase === 'CANCELLED';
  const displayHref = `/display/${encodeURIComponent(view.sessionId)}`;
  const canPause = view.phase === 'COUNTDOWN' || view.phase === 'QUESTION_OPEN';
  const canFinishEarly = view.phase === 'LEADERBOARD' && !isLastQuestion(view);
  const primaryDisabled = !primary || !!primary.disabled || (!!primary.action && (offline || busy));
  const santaPhoto = useSantaPhoto();
  const santaMode = useTheme().theme === 'christmas';
  const [santaOpen, setSantaOpen] = useState(false);
  const santaDialog = santaMode ? <SantaModeDialog open={santaOpen} onClose={() => setSantaOpen(false)} /> : null;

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
        {sound?.supported && sound.needsUnlock ? <SoundUnlockChip onUnlock={sound.unlock} /> : null}
        <Button ref={showRef} size="sm" variant="secondary" icon={<IconChevronUp size={18} />} onClick={(e) => toggle(false, e)} aria-expanded={false}>
          Show controls
        </Button>
        {santaDialog}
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
          {sound ? <SoundControls audio={sound} variant="host" /> : null}
          {santaMode && view.phase === 'LOBBY' ? (
            <Button size="sm" variant="ghost" icon={<IconEdit size={18} />} href="/cast" target="_blank" rel="noopener">
              Edit cast
              <span className="sr-only"> (opens in a new tab)</span>
            </Button>
          ) : null}
          {santaMode ? (
            <Button size="sm" variant="ghost" icon={<IconSantaHat size={18} />} onClick={() => setSantaOpen(true)} aria-haspopup="dialog">
              Santa mode
              {santaPhoto ? <span className="rounded-full bg-flare px-2 py-0.5 text-xs font-bold text-ink">On</span> : null}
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
      {santaDialog}
    </aside>
  );
}

// ---------------------------------------------------------------------------
// Santa mode
// ---------------------------------------------------------------------------

/** Santa hat on the kit's 24×24 / 2px-stroke grid (decorative). */
export function IconSantaHat({ size = 20, className, ...rest }: IconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className}
      {...rest}
    >
      <path d="M5 16.5C5.5 9.5 9 5 13.5 5c3.2 0 5.6 2.3 6 6.2M15.8 16.5c.4-2.8 1.6-4.7 3.7-5.3" />
      <rect x="3" y="16.5" width="15" height="4.5" rx="2.25" />
      <circle cx="19.6" cy="13.4" r="2" />
    </svg>
  );
}

export const SANTA_PRIVACY_LINE = 'Stays on this device only — never uploaded.';

export interface SantaModeDialogProps {
  open: boolean;
  onClose: () => void;
}

/**
 * Pick / adjust / remove the Santa photo. Everything happens in this browser: the file is decoded
 * and shrunk on a canvas and saved to localStorage; the projector screens update live.
 */
export function SantaModeDialog({ open, onClose }: SantaModeDialogProps) {
  const photo = useSantaPhoto();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setStatus('');
  }, [open]);

  async function pick(file: File | undefined) {
    if (!file) return;
    setError(null);
    setStatus('');
    setBusy(true);
    try {
      await saveSantaPhoto(file);
      setStatus('Photo ready. Ho ho ho, Santa is in the house!');
    } catch (err) {
      setError(err instanceof SantaPhotoError ? err.message : 'Something went wrong preparing that photo. Try another one.');
    } finally {
      setBusy(false);
    }
  }

  function adjust(next: Partial<SantaAdjust>) {
    try {
      saveSantaAdjust(next);
      setError(null);
    } catch (err) {
      setError(err instanceof SantaPhotoError ? err.message : "Couldn't save that change.");
    }
  }

  function remove() {
    clearSantaPhoto();
    setError(null);
    setStatus('Photo removed from this device.');
    // The Remove button disappears with the photo; keep keyboard focus inside the dialog.
    requestAnimationFrame(() => fileRef.current?.focus());
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Santa mode"
      description="Our cartoon Santa hosts the lobby and the final podium. Add a photo to put your face (or a good sport's) under the hat instead."
      size="md"
      footer={
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <SantaModeFields
        photo={photo}
        busy={busy}
        error={error}
        status={status}
        fileRef={fileRef}
        onPick={(file) => void pick(file)}
        onAdjust={adjust}
        onRemove={remove}
      />
    </Dialog>
  );
}

export interface SantaModeFieldsProps {
  photo: SantaPhoto | null;
  busy?: boolean;
  error?: string | null;
  /** Polite screen-reader status ("Photo ready", "Photo removed"). */
  status?: string;
  fileRef?: RefObject<HTMLInputElement | null>;
  onPick: (file: File | undefined) => void;
  onAdjust: (next: Partial<SantaAdjust>) => void;
  onRemove: () => void;
}

/** The dialog body (preview, picker, sliders, remove, privacy note). Stateless, for reuse and tests. */
export function SantaModeFields({ photo, busy = false, error, status = '', fileRef, onPick, onAdjust, onRemove }: SantaModeFieldsProps) {
  const ids = useId();
  const hintId = `${ids}-hint`;
  const errorId = `${ids}-error`;
  const adjustState = photo?.adjust;

  return (
    <div className="flex flex-col gap-5">
      {/* Live preview on a stage-coloured backdrop (what the projector will show). */}
      <div className="stage-bg relative grid min-h-[13.5rem] place-items-center overflow-hidden rounded-card p-4">
        {photo ? (
          <SantaHost
            photo={photo.dataUrl}
            adjust={photo.adjust}
            mood="lobby"
            size={160}
            bubble="right"
            alt="Preview of your photo as Santa"
            bubbleClassName="max-w-[10.5rem] text-[0.95rem]"
          />
        ) : (
          <div className="flex flex-col items-center gap-3 text-center">
            {/* What the projector shows until a photo is added: the cartoon Santa (decorative). */}
            <SantaHost mood="lobby" size={128} bubble="none" animated={false} />
            <p className="max-w-[18rem] text-sm font-semibold text-stage-100">
              No photo yet, so our cartoon Santa is hosting. Pick a smiley, face-forward headshot to take over.
            </p>
          </div>
        )}
        {busy ? (
          <div className="absolute inset-0 grid place-items-center bg-stage-950/80">
            <p className="flex items-center gap-2.5 text-sm font-bold text-white">
              <Spinner size={20} /> Gluing on the beard…
            </p>
          </div>
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <label
            className={cx(
              buttonClasses({ variant: photo ? 'secondary' : 'primary', size: 'md' }),
              'cursor-pointer has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-cobalt',
              busy && 'pointer-events-none opacity-55',
            )}
          >
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="sr-only"
              disabled={busy}
              aria-describedby={error ? `${errorId} ${hintId}` : hintId}
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                const file = e.target.files?.[0];
                e.target.value = ''; // so picking the same file again still fires change
                onPick(file);
              }}
            />
            <IconImage size={18} />
            {photo ? 'Choose a different photo' : 'Choose a photo'}
          </label>
          {photo ? (
            <Button variant="secondary" icon={<IconTrash size={18} />} onClick={onRemove} disabled={busy} className="text-bad!">
              Remove photo
            </Button>
          ) : null}
        </div>
        <p id={hintId} className="text-sm text-ink-muted">
          PNG, JPEG, WebP or GIF, up to 10 MB. It is cropped to a small square right here on this device.
        </p>
        {error ? (
          <p id={errorId} role="alert" className="flex items-start gap-2 rounded-control bg-bad-soft p-3 text-sm font-medium text-bad">
            <IconAlert size={18} className="mt-px shrink-0" />
            <span>{error}</span>
          </p>
        ) : null}
        <p aria-live="polite" className="sr-only">
          {status}
        </p>
      </div>

      {adjustState ? (
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-2 text-sm font-bold text-ink">Line your face up with the hat and beard</legend>
          <SantaRange
            label="Zoom"
            min={SANTA_ZOOM_MIN}
            max={SANTA_ZOOM_MAX}
            step={0.05}
            value={adjustState.zoom}
            valueText={`${Math.round(adjustState.zoom * 100)}%`}
            startLabel="Whole photo"
            endLabel="Close-up"
            onChange={(zoom) => onAdjust({ zoom })}
          />
          <SantaRange
            label="Move face up / down"
            min={SANTA_OFFSET_MIN}
            max={SANTA_OFFSET_MAX}
            step={1}
            value={adjustState.offsetY}
            valueText={santaOffsetText(adjustState.offsetY)}
            startLabel="Up"
            endLabel="Down"
            onChange={(offsetY) => onAdjust({ offsetY })}
          />
          <Switch
            checked={adjustState.glasses}
            onChange={(glasses) => onAdjust({ glasses })}
            label="Tiny spectacles"
            description="For checking the list twice."
          />
          <div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onAdjust({ zoom: 1, offsetY: 0 })}
              disabled={adjustState.zoom === 1 && adjustState.offsetY === 0}
            >
              Reset position
            </Button>
          </div>
        </fieldset>
      ) : null}

      <div className="rounded-card border-2 border-good/30 bg-good-soft px-4 py-3">
        <p className="flex items-center gap-2 font-bold text-good">
          <IconLock size={18} className="shrink-0" />
          {SANTA_PRIVACY_LINE}
        </p>
        <p className="mt-1 text-sm text-ink">
          Saved in this browser only. It shows on this screen and on the Projector view opened in this browser, never on
          players&rsquo; phones. Remove it any time.
        </p>
      </div>
    </div>
  );
}

/** "Centred", "Up 10%", "Down 4%" (shown next to the slider and used as aria-valuetext). */
export function santaOffsetText(offsetY: number): string {
  if (offsetY === 0) return 'Centred';
  return offsetY < 0 ? `Up ${Math.abs(offsetY)}%` : `Down ${offsetY}%`;
}

interface SantaRangeProps {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  /** Shown next to the label and spoken (aria-valuetext), e.g. "140%" or "Up 10%". */
  valueText: string;
  startLabel: string;
  endLabel: string;
  onChange: (value: number) => void;
}

/** Labelled native range input (arrow keys, Home/End, Page Up/Down all work). */
function SantaRange({ label, min, max, step, value, valueText, startLabel, endLabel, onChange }: SantaRangeProps) {
  const id = useId();
  return (
    <div className="flex flex-col">
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="text-sm font-semibold text-ink">
          {label}
        </label>
        <span aria-hidden="true" className="text-sm font-semibold tabular-nums text-ink-muted">
          {valueText}
        </span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={valueText}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-11 w-full cursor-pointer accent-cobalt"
      />
      <div aria-hidden="true" className="-mt-1 flex justify-between text-xs text-ink-muted">
        <span>{startLabel}</span>
        <span>{endLabel}</span>
      </div>
    </div>
  );
}
