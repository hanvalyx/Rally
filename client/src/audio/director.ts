/**
 * AudioDirector — turns the stream of game views (host / projector) into engine commands:
 *
 *   LOBBY          lobby music
 *   COUNTDOWN      music fades out; a tick on each remaining second and a "go" accent exactly when
 *                  the server's countdown ends (countdownEndsAt, corrected by the clock offset)
 *   QUESTION_OPEN  question music, restarted for every question; extra tension for the last 5 s
 *                  before the deadline
 *   ANSWER_LOCKED  time's-up effect, music fades out (also when the view jumps straight to REVEAL)
 *   REVEAL         reveal sting (shortly after the time's-up effect, so they don't pile up)
 *   LEADERBOARD    leaderboard music
 *   FINISHED       podium music
 *   PAUSED         music fades out and pending countdown beats are dropped; resuming the same
 *                  question fades the same track back in (it isn't restarted)
 *   CANCELLED      everything stops
 *
 * Re-renders with the same phase (answer counts, roster changes…) never restart anything: every
 * command is keyed (track + question + theme, countdown end, deadline). One-shot effects only play
 * for transitions this window actually saw, so opening / reloading a page mid-game, or switching
 * sound on mid-question, picks up the current music without replaying old effects.
 */
import type { ThemeName } from '../../../shared/theme.ts';
import type { GamePhase, StageView } from '../../../shared/types.ts';
import type { AudioEngineLike } from './engine.ts';
import type { MusicTrackId, SfxId } from './manifest.ts';

export type DirectorView = Pick<StageView, 'phase' | 'questionIndex' | 'theme' | 'countdownEndsAt' | 'deadline'>;

/** Tension starts this long before the question deadline. */
export const TENSION_LEAD_MS = 5000;
/** The reveal sting follows the time's-up effect by this much. */
export const STING_AFTER_LOCK_MS = 750;
/** A countdown beat this late (network delay) still plays, right away. */
export const BEAT_TOLERANCE_MS = 80;

export const FADES = {
  /** Music fading out for the 3-2-1. */
  countdown: 0.6,
  /** Question music fading out under the time's-up effect. */
  lock: 0.45,
  pause: 0.5,
  resume: 0.6,
  cancel: 0.4,
  /** Sound switched off / taken over by another window. */
  deactivate: 0.25,
} as const;

export function musicForPhase(phase: GamePhase): MusicTrackId | null {
  switch (phase) {
    case 'LOBBY':
      return 'lobby';
    case 'QUESTION_OPEN':
      return 'question';
    case 'LEADERBOARD':
      return 'leaderboard';
    case 'FINISHED':
      return 'podium';
    default:
      return null;
  }
}

export interface Beat {
  id: Extract<SfxId, 'countdownTick' | 'countdownGo'>;
  delayMs: number;
  /** Ticks: beats left (3, 2, 1). */
  step?: number;
}

/**
 * Countdown beats still ahead at local time `now` for a countdown ending at local `endsAt`:
 * a tick on every whole second before the end (…3, 2, 1) and a "go" at the end.
 */
export function countdownBeats(endsAt: number, now: number, toleranceMs = BEAT_TOLERANCE_MS): Beat[] {
  const remaining = endsAt - now;
  if (remaining < -toleranceMs) return [];
  const beats: Beat[] = [];
  const count = Math.min(10, Math.ceil((remaining + toleranceMs) / 1000));
  for (let n = count; n >= 1; n--) {
    const at = endsAt - n * 1000;
    if (at < now - toleranceMs) continue;
    beats.push({ id: 'countdownTick', delayMs: Math.max(0, at - now), step: n });
  }
  beats.push({ id: 'countdownGo', delayMs: Math.max(0, remaining) });
  return beats;
}

export interface AudioDirectorOptions {
  /** Local clock in ms (default Date.now). */
  now?: () => number;
}

export class AudioDirector {
  private readonly engine: AudioEngineLike;
  private readonly now: () => number;
  private active = false;
  private disposed = false;
  private view: DirectorView | null = null;
  private offset = 0;
  private musicKey: string | null = null;
  private musicPaused = false;
  private countdownKey: string | null = null;
  private tensionKey: string | null = null;
  private cancelled = false;
  private lockedQuestion: number | null = null;
  private lockedAt = 0;
  private revealedQuestion: number | null = null;

  constructor(engine: AudioEngineLike, options: AudioDirectorOptions = {}) {
    this.engine = engine;
    this.now = options.now ?? (() => Date.now());
  }

  get isActive(): boolean {
    return this.active;
  }

  /** Feed every new view (null is ignored). clockOffsetMs = server − local clock. */
  update(view: DirectorView | null, clockOffsetMs = 0): void {
    if (this.disposed || !view) return;
    const prev = this.view;
    this.view = view;
    this.offset = clockOffsetMs;
    if (this.active) this.apply(view, prev, false);
  }

  /**
   * Sound allowed in this window (enabled, not taken over by another window, audio unlocked).
   * Turning on picks up the current phase's music (no catch-up effects); turning off stops everything.
   */
  setActive(active: boolean): void {
    if (this.disposed || active === this.active) return;
    this.active = active;
    this.reset();
    if (!active) {
      this.engine.stopAll(FADES.deactivate);
      return;
    }
    if (this.view) this.apply(this.view, null, true);
  }

  dispose(): void {
    if (this.disposed) return;
    if (this.active) this.engine.stopAll(0.1);
    this.active = false;
    this.disposed = true;
  }

  private reset(): void {
    this.musicKey = null;
    this.musicPaused = false;
    this.countdownKey = null;
    this.tensionKey = null;
    this.cancelled = false;
  }

  private apply(view: DirectorView, prev: DirectorView | null, resync: boolean): void {
    const { phase, questionIndex: qi, theme } = view;
    const now = this.now();
    const entered = !resync && prev !== null && (prev.phase !== phase || prev.questionIndex !== qi);

    if (phase === 'CANCELLED') {
      if (!this.cancelled) {
        this.engine.stopAll(FADES.cancel);
        this.reset();
        this.cancelled = true;
      }
      return;
    }
    this.cancelled = false;

    // ---- one-shot effects for transitions seen live
    if (entered && prev && (phase === 'ANSWER_LOCKED' || phase === 'REVEAL') && prev.phase === 'QUESTION_OPEN' && this.lockedQuestion !== qi) {
      this.engine.playSfx('timeUp', { theme });
      this.lockedQuestion = qi;
      this.lockedAt = now;
    }
    if (entered && prev && phase === 'REVEAL' && (prev.phase === 'QUESTION_OPEN' || prev.phase === 'ANSWER_LOCKED') && this.revealedQuestion !== qi) {
      const delayMs = this.lockedQuestion === qi ? Math.max(0, this.lockedAt + STING_AFTER_LOCK_MS - now) : 0;
      this.engine.playSfx('reveal', { theme, delayMs });
      this.revealedQuestion = qi;
    }

    // ---- music
    if (phase === 'PAUSED') {
      if (this.musicKey !== null && !this.musicPaused) {
        this.engine.pauseMusic(FADES.pause);
        this.musicPaused = true;
      }
    } else {
      const track = musicForPhase(phase);
      if (track) {
        const key = track === 'question' || track === 'leaderboard' ? `${track}:${qi}:${theme}` : `${track}:${theme}`;
        this.setMusic(track, key, theme);
      } else {
        this.stopMusic(phase === 'COUNTDOWN' ? FADES.countdown : FADES.lock);
      }
    }

    // ---- countdown beats (scheduled once per countdown, on the audio clock)
    if (phase === 'COUNTDOWN' && view.countdownEndsAt !== null) {
      const key = `${qi}:${view.countdownEndsAt}`;
      if (key !== this.countdownKey) {
        if (this.countdownKey !== null) this.engine.cancelSfx();
        this.countdownKey = key;
        for (const beat of countdownBeats(view.countdownEndsAt - this.offset, now)) {
          this.engine.playSfx(beat.id, { theme, delayMs: beat.delayMs, step: beat.step });
        }
      }
    } else if (this.countdownKey !== null) {
      // Paused mid-countdown: drop the beats still to come. (Opening the question keeps the "go".)
      if (phase === 'PAUSED') this.engine.cancelSfx();
      this.countdownKey = null;
    }

    // ---- question tension (after the music so it applies to the question track)
    if (phase === 'QUESTION_OPEN' && view.deadline !== null) {
      const key = `${qi}:${view.deadline}`;
      if (key !== this.tensionKey) {
        this.tensionKey = key;
        this.engine.setTension(Math.max(0, view.deadline - this.offset - TENSION_LEAD_MS - now));
      }
    } else if (this.tensionKey !== null) {
      if (phase === 'PAUSED') this.engine.setTension(null);
      this.tensionKey = null;
    }
  }

  private setMusic(track: MusicTrackId, key: string, theme: ThemeName): void {
    if (key !== this.musicKey) {
      this.engine.playMusic(track, { theme });
      this.musicKey = key;
      this.musicPaused = false;
    } else if (this.musicPaused) {
      this.engine.resumeMusic(FADES.resume);
      this.musicPaused = false;
    }
  }

  private stopMusic(fadeSec: number): void {
    if (this.musicKey === null) return;
    this.engine.stopMusic(fadeSec);
    this.musicKey = null;
    this.musicPaused = false;
  }
}
