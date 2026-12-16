/**
 * useGameAudio — background music + sound effects for the host and projector pages.
 *
 *   const audio = useGameAudio({ view, clockOffsetMs: game.clockOffsetMs, role: 'host' });
 *   <SoundControls audio={audio} />
 *
 * - role 'host': on by default (localStorage 'rally:sound' = { enabled, volume }).
 *   role 'display': off until "Play sound on this screen" is switched on (per tab).
 * - Browsers block audio until the user interacts with the page. The AudioContext is only created
 *   from a gesture: any click / key press / tap on the page unlocks it (e.g. the host's Start game),
 *   or straight away when the user already interacted with the app before this page opened (the
 *   dashboard's Launch click). Until then `needsUnlock` is true and the controls show
 *   "Click to enable sound".
 * - Only one Rally window per browser plays (claim.ts); the others report `yielded`.
 * - Everything stops when the page unmounts.
 * Players' phones never use this.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { StageView } from '../../../shared/types.ts';
import { openAudioChannel, SoundClaim, type ClaimState } from './claim.ts';
import { AudioDirector } from './director.ts';
import { AudioEngine, isWebAudioSupported, type EngineState } from './engine.ts';
import { loadDisplaySoundOn, saveDisplaySoundOn, saveSoundSettings, useSoundSettings } from './settings.ts';

export type SoundRole = 'host' | 'display';

export interface GameAudioControls {
  role: SoundRole;
  /** Web Audio is available in this browser (controls are hidden otherwise). */
  supported: boolean;
  /** Sound is switched on for this window (unless another window took it over). */
  on: boolean;
  /** Switched on, but another Rally window in this browser has the sound right now. */
  yielded: boolean;
  /** On, but the browser still blocks audio until a click: show "Click to enable sound". */
  needsUnlock: boolean;
  /** 0–1 */
  volume: number;
  engineState: EngineState;
  toggle(): void;
  setOn(on: boolean): void;
  setVolume(volume: number): void;
  /** Call from a click handler. */
  unlock(): void;
}

export interface UseGameAudioOptions {
  view: StageView | null;
  clockOffsetMs: number;
  role: SoundRole;
}

export const GESTURE_EVENTS = ['pointerdown', 'pointerup', 'keydown', 'touchend', 'click'] as const;

/** "Click to enable sound" is shown when this window should play but the AudioContext isn't running. */
export function computeNeedsUnlock(input: { supported: boolean; wants: boolean; owner: boolean; engineState: EngineState }): boolean {
  return input.supported && input.wants && input.owner && (input.engineState === 'idle' || input.engineState === 'suspended');
}

/** The director may play only when sound is wanted here, this window owns it and audio is unlocked. */
export function computeActive(input: { supported: boolean; wants: boolean; owner: boolean; engineState: EngineState }): boolean {
  return input.supported && input.wants && input.owner && input.engineState === 'running';
}

/** The user already interacted with this document (sticky activation), so audio may start now. */
export function hasStickyActivation(): boolean {
  try {
    const nav = (typeof navigator !== 'undefined' ? navigator : null) as unknown as { userActivation?: { hasBeenActive?: boolean } } | null;
    return !!nav?.userActivation?.hasBeenActive;
  } catch {
    return false;
  }
}

const NO_CLAIM: ClaimState = { wants: false, owner: false, yielded: false, probing: false };

export function useGameAudio({ view, clockOffsetMs, role }: UseGameAudioOptions): GameAudioControls {
  const settings = useSoundSettings();
  const [displayOn, setDisplayOn] = useState(() => (role === 'display' ? loadDisplaySoundOn() : false));
  const wants = role === 'host' ? settings.enabled : displayOn;
  const [supported] = useState(isWebAudioSupported);
  const [engineState, setEngineState] = useState<EngineState>('idle');
  const [claimState, setClaimState] = useState<ClaimState>(NO_CLAIM);

  const engineRef = useRef<AudioEngine | null>(null);
  const directorRef = useRef<AudioDirector | null>(null);
  const claimRef = useRef<SoundClaim | null>(null);
  const wantsRef = useRef(wants);
  const volumeRef = useRef(settings.volume);

  useEffect(() => {
    wantsRef.current = wants;
    volumeRef.current = settings.volume;
  });

  // Engine + director + window claim live exactly as long as the page (re-created on remount).
  useEffect(() => {
    if (!supported) return;
    const engine = new AudioEngine({ volume: volumeRef.current });
    const director = new AudioDirector(engine);
    const claim = new SoundClaim({ channel: openAudioChannel(), onChange: setClaimState });
    engineRef.current = engine;
    directorRef.current = director;
    claimRef.current = claim;
    const unsubscribe = engine.subscribe(() => setEngineState(engine.state));
    setEngineState(engine.state);
    claim.setWants(wantsRef.current, false);

    // Leaving the page hands the sound to another window that wants it; coming back from the
    // back/forward cache asks again (without taking it from whoever plays now).
    const onHide = () => claim.setWants(false);
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) claim.setWants(wantsRef.current, false);
    };
    window.addEventListener('pagehide', onHide);
    window.addEventListener('pageshow', onShow);
    return () => {
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('pageshow', onShow);
      unsubscribe();
      director.dispose();
      engine.dispose();
      claim.dispose();
      if (engineRef.current === engine) engineRef.current = null;
      if (directorRef.current === director) directorRef.current = null;
      if (claimRef.current === claim) claimRef.current = null;
      setClaimState(NO_CLAIM);
    };
  }, [supported]);

  // The setting changed elsewhere (another tab): follow it, without stealing the sound.
  useEffect(() => {
    claimRef.current?.setWants(wants, false);
  }, [wants]);

  useEffect(() => {
    engineRef.current?.setVolume(settings.volume);
  }, [settings.volume]);

  useEffect(() => {
    directorRef.current?.update(view, clockOffsetMs);
  }, [view, clockOffsetMs]);

  const gate = { supported, wants, owner: claimState.owner, engineState };
  const active = computeActive(gate);
  const needsUnlock = computeNeedsUnlock(gate);

  useEffect(() => {
    directorRef.current?.setActive(active);
  }, [active]);

  // Unlock on the first gesture anywhere on the page (or at once with sticky activation).
  useEffect(() => {
    if (!needsUnlock) return;
    if (hasStickyActivation()) engineRef.current?.unlock();
    const onGesture = () => engineRef.current?.unlock();
    for (const type of GESTURE_EVENTS) window.addEventListener(type, onGesture, true);
    return () => {
      for (const type of GESTURE_EVENTS) window.removeEventListener(type, onGesture, true);
    };
  }, [needsUnlock]);

  const setOn = useCallback(
    (next: boolean) => {
      if (role === 'host') {
        saveSoundSettings({ enabled: next });
      } else {
        setDisplayOn(next);
        saveDisplaySoundOn(next);
      }
      claimRef.current?.setWants(next, true);
      // This click is the gesture browsers want before audio may start.
      if (next) engineRef.current?.unlock();
    },
    [role],
  );

  const on = supported && wants && !claimState.yielded;
  const toggle = useCallback(() => setOn(!on), [on, setOn]);
  const setVolume = useCallback((volume: number) => {
    saveSoundSettings({ volume });
  }, []);
  const unlock = useCallback(() => engineRef.current?.unlock(), []);

  return {
    role,
    supported,
    on,
    yielded: supported && claimState.yielded,
    needsUnlock,
    volume: settings.volume,
    engineState,
    toggle,
    setOn,
    setVolume,
    unlock,
  };
}
