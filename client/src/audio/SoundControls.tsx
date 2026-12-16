/**
 * Sound controls for the presenter bar (host) and the projector page (display):
 *  - a one-click toggle button with a speaker icon (aria-pressed): "Sound" on the host (icon only
 *    below 2xl, so the presenter bar keeps one row on laptop screens), "Play sound on this screen"
 *    on the projector;
 *  - a small disclosure button next to it opening a labelled volume slider (native range input:
 *    arrows, Home/End, Page Up/Down) in a popover, so the slider takes no room in the bar;
 *  - "Playing in another Rally window" when another window of this browser has the sound;
 *  - a "Click to enable sound" chip while the browser still blocks audio.
 * Built from the UI kit and theme tokens, so it follows the Classic and Christmas looks.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';
import { Button, buttonClasses } from '../ui/Button.tsx';
import { cx } from '../ui/cx.ts';
import { IconChevronDown, IconChevronUp, type IconProps } from '../ui/icons.tsx';
import type { GameAudioControls } from './useGameAudio.ts';

export const SOUND_DEVICE_HINT = 'Turn sound on only on the device connected to the speakers.';
export const UNLOCK_LABEL = 'Click to enable sound';
export const YIELDED_LABEL = 'Playing in another Rally window';

/** Speaker (with sound waves, or crossed out when muted) on the kit's 24×24 / 2px-stroke grid. */
export function IconSpeaker({ muted = false, size = 20, className, ...rest }: IconProps & { muted?: boolean }) {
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
      data-muted={muted ? 'true' : 'false'}
      {...rest}
    >
      <path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" />
      {muted ? <path d="M16 9.5l5 5M21 9.5l-5 5" /> : <path d="M15.5 9.2a4 4 0 0 1 0 5.6M18.3 6.6a7.6 7.6 0 0 1 0 10.8" />}
    </svg>
  );
}

export function SoundUnlockChip({ onUnlock, className }: { onUnlock: () => void; className?: string }) {
  return (
    <button
      type="button"
      onClick={onUnlock}
      data-sound-unlock=""
      className={cx(
        "relative inline-flex min-h-10 items-center gap-1.5 rounded-full border-2 border-flare bg-flare px-3.5 text-sm font-bold text-ink shadow-sm before:absolute before:-inset-1 before:content-[''] hover:bg-flare-strong",
        className,
      )}
    >
      <IconSpeaker size={16} />
      {UNLOCK_LABEL}
    </button>
  );
}

export interface SoundControlsProps {
  audio: GameAudioControls;
  /** 'host' = presenter bar ("Sound"); 'display' = projector ("Play sound on this screen"). */
  variant?: 'host' | 'display';
  /** Fade the toggle and slider out (projector when idle); the unlock chip always stays visible. */
  dimmed?: boolean;
  className?: string;
}

/**
 * The volume slider behind a small disclosure button (aria-expanded), so it takes no room in the
 * bar it sits in: the presenter bar (opens upwards) and the projector's top bar (opens downwards)
 * keep their single row. Closes on Escape (focus back on the button), a click outside, focus
 * leaving it, or when the controls fade out. The popover lines up with the button's start edge on
 * the host (the controls sit on the left of the bar) and its end edge on the projector (top-right
 * corner), and flips once if that would run off the screen.
 */
function VolumeDisclosure({ audio, placement, dimmed }: { audio: GameAudioControls; placement: 'above' | 'below'; dimmed: boolean }) {
  const volumeId = useId();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const defaultEnd = placement === 'below';
  const [alignEnd, setAlignEnd] = useState(defaultEnd);
  const flipped = useRef(false);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const pct = Math.round(audio.volume * 100);

  useEffect(() => {
    if (dimmed) setOpen(false);
  }, [dimmed]);

  // Keep the popover on screen (measured before paint).
  useLayoutEffect(() => {
    if (!open) {
      flipped.current = false;
      if (alignEnd !== defaultEnd) setAlignEnd(defaultEnd);
      return;
    }
    const r = panelRef.current?.getBoundingClientRect();
    if (flipped.current || !r || !r.width) return;
    const vw = document.documentElement.clientWidth || window.innerWidth;
    if ((!alignEnd && r.right > vw - 8) || (alignEnd && r.left < 8)) {
      flipped.current = true;
      setAlignEnd(!alignEnd);
    }
  }, [open, alignEnd, defaultEnd]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  function onKeyDown(e: KeyboardEvent<HTMLSpanElement>) {
    if (e.key !== 'Escape' || !open) return;
    e.stopPropagation();
    setOpen(false);
    buttonRef.current?.focus();
  }

  function onBlur(e: FocusEvent<HTMLSpanElement>) {
    if (open && !e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
  }

  const Chevron = (placement === 'above') === open ? IconChevronDown : IconChevronUp;
  return (
    <span ref={wrapRef} className="relative inline-flex" onKeyDown={onKeyDown} onBlur={onBlur}>
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        title={`Volume ${pct}%`}
        onClick={() => setOpen((o) => !o)}
        data-sound-volume=""
        className={buttonClasses({ variant: 'ghost', size: 'sm', className: 'px-1.5!' })}
      >
        <Chevron size={18} />
        <span className="sr-only">{`Volume, ${pct}%`}</span>
      </button>
      <div
        ref={panelRef}
        id={panelId}
        hidden={!open}
        className={cx(
          open ? 'flex' : 'hidden',
          'absolute z-40 w-60 items-center gap-2 rounded-card bg-stage-900 px-3 py-1.5 shadow-pop ring-1 ring-white/15',
          alignEnd ? 'right-0' : 'left-0',
          placement === 'above' ? 'bottom-full mb-2' : 'top-full mt-2',
        )}
      >
        <label htmlFor={volumeId} className="sr-only">
          Sound volume
        </label>
        <input
          id={volumeId}
          type="range"
          min={0}
          max={100}
          step={5}
          value={pct}
          aria-valuetext={`${pct}%`}
          onChange={(e) => audio.setVolume(Number(e.target.value) / 100)}
          className="h-10 min-w-0 flex-1 cursor-pointer accent-flare"
        />
        <span aria-hidden="true" className="w-10 text-right text-xs font-semibold tabular-nums text-stage-200">
          {pct}%
        </span>
      </div>
    </span>
  );
}

export function SoundControls({ audio, variant = 'host', dimmed = false, className }: SoundControlsProps) {
  if (!audio.supported) return null;
  const host = variant === 'host';
  const showVolume = host || audio.on;
  return (
    <div role="group" aria-label="Sound" className={cx('flex flex-wrap items-center gap-x-2 gap-y-1', className)}>
      <span className={cx('flex flex-wrap items-center gap-x-1 transition-opacity duration-300', dimmed ? 'opacity-0' : 'opacity-100')}>
        <Button
          size="sm"
          variant="ghost"
          icon={<IconSpeaker muted={!audio.on} size={18} />}
          aria-pressed={audio.on}
          onClick={audio.toggle}
          title={SOUND_DEVICE_HINT}
          data-sound-toggle=""
          // Presenter bar: just the speaker (its waves / cross show on or off) below 2xl, so the bar
          // keeps one row on laptop screens; the "Sound On/Off" words come back where there is room.
          className={host ? 'max-2xl:px-2.5' : undefined}
        >
          <span className={host ? 'max-2xl:sr-only' : undefined}>{host ? 'Sound' : 'Play sound on this screen'}</span>
          <span
            aria-hidden="true"
            className={cx('rounded-full px-2 py-0.5 text-xs font-bold', audio.on ? 'bg-flare text-ink' : 'bg-white/10 text-stage-200', host && 'max-2xl:hidden')}
          >
            {audio.on ? 'On' : 'Off'}
          </span>
        </Button>
        {showVolume ? <VolumeDisclosure audio={audio} placement={host ? 'above' : 'below'} dimmed={dimmed} /> : null}
        {audio.yielded ? <span className="ml-1 text-xs font-medium text-stage-200">{YIELDED_LABEL}</span> : null}
      </span>
      {audio.needsUnlock ? <SoundUnlockChip onUnlock={audio.unlock} /> : null}
    </div>
  );
}
