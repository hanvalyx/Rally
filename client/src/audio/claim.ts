/**
 * "One player only": among the Rally windows of ONE browser (host page, projector pages), only the
 * window that most recently turned sound on plays; the others mute themselves. Coordinated over a
 * BroadcastChannel('rally-audio'). Different devices can't see each other and are independent by
 * design: turn sound on only on the device connected to the speakers.
 *
 * Protocol (every message carries the sender's random window id):
 *   claim   { at }  "I play now" — sent when the user turns sound on (explicit). Every other window
 *                   that is playing yields if the claim is newer than its own (time, then id breaks ties,
 *                   so two windows claiming at once always end with exactly one player).
 *   query           sent when a window that already wants sound opens (e.g. the host page loading with
 *                   sound on). Opening a page is not "turning sound on": if someone answers
 *   playing { at }  within PROBE_MS, the new window stays quiet; otherwise it claims.
 *   release         the player turned sound off or closed: windows that still want sound re-claim
 *                   (the newest claim wins as above).
 * Without BroadcastChannel (old browsers) every window that wants sound plays.
 */

export const AUDIO_CHANNEL_NAME = 'rally-audio';
export const PROBE_MS = 150;

export type ClaimMessage =
  | { type: 'claim'; id: string; at: number }
  | { type: 'query'; id: string }
  | { type: 'playing'; id: string; at: number }
  | { type: 'release'; id: string };

/** The subset of BroadcastChannel used here (fakeable in tests). */
export interface ChannelLike {
  postMessage(message: unknown): void;
  close(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

export interface ClaimState {
  /** The window wants sound (its toggle / setting is on). */
  wants: boolean;
  /** This window is the one that plays. */
  owner: boolean;
  /** Wants sound, but another window in this browser has it. */
  yielded: boolean;
  /** Waiting to hear whether another window is playing (just opened). */
  probing: boolean;
}

export interface SoundClaimOptions {
  channel: ChannelLike | null;
  id?: string;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  onChange?: (state: ClaimState) => void;
}

function randomId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch {
    /* fall through */
  }
  return `w${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
}

/** Opens the shared channel, or null where BroadcastChannel is unavailable. */
export function openAudioChannel(): ChannelLike | null {
  try {
    if (typeof BroadcastChannel === 'undefined') return null;
    return new BroadcastChannel(AUDIO_CHANNEL_NAME) as unknown as ChannelLike;
  } catch {
    return null;
  }
}

/** True when claim (at, id) is newer than (mineAt, mineId). */
export function isNewerClaim(at: number, id: string, mineAt: number, mineId: string): boolean {
  return at > mineAt || (at === mineAt && id > mineId);
}

function isMessage(data: unknown): data is ClaimMessage {
  if (!data || typeof data !== 'object') return false;
  const m = data as Record<string, unknown>;
  if (typeof m.id !== 'string') return false;
  if (m.type === 'query' || m.type === 'release') return true;
  return (m.type === 'claim' || m.type === 'playing') && typeof m.at === 'number' && Number.isFinite(m.at);
}

export class SoundClaim {
  readonly id: string;
  private channel: ChannelLike | null;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly onChange: ((state: ClaimState) => void) | undefined;
  private wants = false;
  private claimAt: number | null = null;
  private yielded = false;
  private probeTimer: unknown = null;
  private disposed = false;

  constructor(options: SoundClaimOptions) {
    this.id = options.id ?? randomId();
    this.channel = options.channel;
    this.now = options.now ?? (() => Date.now());
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = options.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    this.onChange = options.onChange;
    if (this.channel) this.channel.onmessage = (e) => this.receive(e.data);
  }

  get state(): ClaimState {
    const owner = this.wants && (this.channel ? this.claimAt !== null : true);
    return { wants: this.wants, owner, yielded: this.wants && !owner && this.yielded, probing: this.probeTimer !== null };
  }

  /**
   * explicit = the user just turned sound on here (takes the sound from any other window);
   * otherwise (page opened with sound already on) only take it if nobody else is playing.
   */
  setWants(wants: boolean, explicit = false): void {
    if (this.disposed) return;
    if (!wants) {
      if (!this.wants) return;
      const wasOwner = this.claimAt !== null;
      this.wants = false;
      this.stopProbe();
      this.claimAt = null;
      this.yielded = false;
      if (wasOwner) this.post({ type: 'release', id: this.id });
      this.changed();
      return;
    }
    const was = this.wants;
    this.wants = true;
    if (explicit) {
      this.claim();
      return;
    }
    if (was) return; // already wanting: never steal the sound without an explicit click
    if (!this.channel) {
      this.changed();
      return;
    }
    this.startProbe();
  }

  /** Releases the sound (if held) and stops listening. */
  dispose(): void {
    if (this.disposed) return;
    if (this.claimAt !== null) this.post({ type: 'release', id: this.id });
    this.stopProbe();
    this.disposed = true;
    this.claimAt = null;
    if (this.channel) {
      this.channel.onmessage = null;
      try {
        this.channel.close();
      } catch {
        /* ignore */
      }
    }
    this.channel = null;
  }

  private claim(): void {
    this.stopProbe();
    this.yielded = false;
    this.claimAt = this.now();
    this.post({ type: 'claim', id: this.id, at: this.claimAt });
    this.changed();
  }

  private yieldTo(): void {
    this.stopProbe();
    this.claimAt = null;
    this.yielded = true;
    this.changed();
  }

  private startProbe(): void {
    this.stopProbe();
    this.yielded = false;
    this.claimAt = null;
    // Arm the timer before asking, so an immediate answer finds the probe running and cancels it.
    this.probeTimer = this.setTimer(() => {
      this.probeTimer = null;
      if (this.wants && !this.disposed && !this.yielded) this.claim();
    }, PROBE_MS);
    this.changed();
    this.post({ type: 'query', id: this.id });
  }

  private stopProbe(): void {
    if (this.probeTimer !== null) {
      this.clearTimer(this.probeTimer);
      this.probeTimer = null;
    }
  }

  private receive(data: unknown): void {
    if (this.disposed || !isMessage(data) || data.id === this.id) return;
    switch (data.type) {
      case 'claim':
      case 'playing':
        if (!this.wants) return;
        if (this.probeTimer !== null) {
          this.yieldTo();
        } else if (this.claimAt !== null) {
          if (isNewerClaim(data.at, data.id, this.claimAt, this.id)) this.yieldTo();
          // An older claim racing ours: ours wins; the other window yields when it hears ours.
        } else if (!this.yielded) {
          this.yielded = true;
          this.changed();
        }
        return;
      case 'query':
        if (this.claimAt !== null) this.post({ type: 'playing', id: this.id, at: this.claimAt });
        return;
      case 'release':
        if (this.wants && this.yielded) this.claim();
        return;
    }
  }

  private post(message: ClaimMessage): void {
    try {
      this.channel?.postMessage(message);
    } catch {
      /* channel closed */
    }
  }

  private changed(): void {
    this.onChange?.(this.state);
  }
}
