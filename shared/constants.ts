/** Product limits shared by client validation and server enforcement. */

export const APP_NAME = 'Rally';

export const LIMITS = {
  quizTitle: 120,
  quizDescription: 500,
  prompt: 300,
  optionText: 120,
  explanation: 500,
  imageAlt: 200,
  inviteLabel: 60,
  displayName: 50,
  emailMax: 254,
  passwordMin: 8,
  passwordMax: 200,
  nicknameMin: 2,
  nicknameMax: 20,
  minOptions: 2,
  maxOptions: 6,
  maxQuestions: 100,
  minDurationSec: 5,
  maxDurationSec: 240,
  minPoints: 0,
  maxPoints: 5000,
  /** Hard cap per live session (MVP target is 50). */
  maxPlayersPerSession: 200,
  /** Max invite lifetime in hours (30 days). */
  maxInviteHours: 24 * 30,
  maxInviteUses: 1000,
} as const;

export const DURATION_PRESETS_SEC = [5, 10, 20, 30, 45, 60, 90, 120] as const;
export const POINTS_PRESETS = [0, 500, 1000, 2000] as const;

export const DEFAULT_DURATION_SEC = 20;
export const DEFAULT_POINTS = 1000;

/** Answers received up to this many ms after the deadline are still accepted (network jitter).
 *  They score as if received exactly at the deadline (i.e. the 50% floor). */
export const ANSWER_GRACE_MS = 300;

export const PIN_LENGTH = 6;

/** Stored media keys: random id + extension. */
export const MEDIA_KEY_RE = /^[A-Za-z0-9_-]{16,64}\.(png|jpg|gif|webp)$/;
/** Option / question ids accepted from clients (UUIDs in practice). */
export const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

export const ALLOWED_IMAGE_MIME = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export type AllowedImageMime = (typeof ALLOWED_IMAGE_MIME)[number];

export const MAX_IMAGE_DIMENSION = 6000;

/** Number of leaderboard rows shown on each surface (masterplan §15 defaults). */
export const LEADERBOARD_SIZE = { stage: 10, phone: 5, podium: 3 } as const;

export function mediaUrl(key: string | null | undefined): string | null {
  return key ? `/media/${key}` : null;
}

export const TRUE_FALSE_LABELS = ['True', 'False'] as const;
