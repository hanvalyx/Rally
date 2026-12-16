/**
 * Pure helpers shared by the authoring pages (editor, preview, share).
 * No React and no I/O here, so the logic stays easy to reason about.
 */
import { ALLOWED_IMAGE_MIME, DEFAULT_POINTS, LIMITS, mediaUrl } from '../../../../shared/constants.ts';
import { isScored, normalizeForType, validateQuestionForPublish } from '../../../../shared/validation.ts';
import { DEFAULT_IMAGE_DISPLAY, isDefaultImageDisplay, resolveImageDisplay } from '../../../../shared/imageDisplay.ts';
import type {
  ImageDisplay,
  ImageFrame,
  InviteInfo,
  InvitePreview,
  PublicQuestion,
  Question,
  QuestionInput,
  QuestionOption,
  QuestionType,
  SessionCreated,
  ValidationIssue,
} from '../../../../shared/types.ts';

/** Editable fields of a question (the PUT body without baseRevision). */
export type QuestionContent = Omit<QuestionInput, 'baseRevision'>;

export const QUESTION_TYPES: readonly QuestionType[] = ['single', 'multi', 'truefalse', 'poll'];

/** Debounce between the last keystroke and the autosave request. */
export const AUTOSAVE_DELAY_MS = 700;

/**
 * Upload size limit used until GET /api/config answers (or if it fails): the server's default
 * MAX_UPLOAD_BYTES. The real limit comes from the server (see uploads.ts).
 */
export const DEFAULT_MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** "5 MB", "10 MB", "2.5 MB". */
export function formatMegabytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  const rounded = mb >= 10 ? Math.round(mb) : Math.round(mb * 10) / 10;
  return `${rounded.toLocaleString('en')} MB`;
}

/** Why an image can't be uploaded (null = fine). `maxBytes` is the server's MAX_UPLOAD_BYTES. */
export function imageFileProblem(file: { type: string; size: number }, maxBytes: number): string | null {
  if (file.type && !(ALLOWED_IMAGE_MIME as readonly string[]).includes(file.type)) return 'Use a PNG, JPEG, GIF or WebP image.';
  if (file.size > maxBytes) return `That image is larger than ${formatMegabytes(maxBytes)}. Try a smaller or compressed version.`;
  if (file.size === 0) return 'That file is empty.';
  return null;
}

/** UUID v4 for client-generated option ids (works on plain-http LAN origins too). */
export { newClientId } from '../../../../shared/ids.ts';
import { newClientId } from '../../../../shared/ids.ts';

export function newOption(text = ''): QuestionOption {
  return { id: newClientId(), text, imageKey: null, imageAlt: '', isCorrect: false };
}

export function cloneOptions(options: readonly QuestionOption[]): QuestionOption[] {
  return options.map((o) => ({ ...o }));
}

/** Detach the editable content from a server question. */
export function contentOf(q: Question | QuestionContent): QuestionContent {
  return {
    type: q.type,
    prompt: q.prompt,
    imageKey: q.imageKey,
    imageAlt: q.imageAlt,
    durationSec: q.durationSec,
    points: q.points,
    explanation: q.explanation,
    options: cloneOptions(q.options),
    imageDisplay: cloneImageDisplay(q.imageDisplay),
  };
}

// ---------------------------------------------------------------------------
// Image framing (enhancement 3)
// ---------------------------------------------------------------------------

function cloneImageDisplay(d: ImageDisplay | null | undefined): ImageDisplay | null {
  return d ? { stage: { ...d.stage }, phone: { ...d.phone } } : null;
}

/** Settings as stored: null for the original look, otherwise the resolved (clamped) values. */
export function normalizeImageDisplay(d: ImageDisplay | null | undefined): ImageDisplay | null {
  return !d || isDefaultImageDisplay(d) ? null : resolveImageDisplay(d);
}

/** Same framing? (null / missing / an object equal to the original look are all the same.) */
export function sameImageDisplay(a: ImageDisplay | null | undefined, b: ImageDisplay | null | undefined): boolean {
  return JSON.stringify(resolveImageDisplay(a)) === JSON.stringify(resolveImageDisplay(b));
}

const FIT_WORDS = { contain: 'whole picture', cover: 'fill' } as const;
const SIZE_WORDS = { small: 'small', medium: 'medium', large: 'large', xlarge: 'extra large' } as const;

function describeFrame(f: ImageFrame & { size: keyof typeof SIZE_WORDS }, def: ImageFrame & { size: string }): string[] {
  const parts: string[] = [];
  if (f.fit !== def.fit) parts.push(FIT_WORDS[f.fit]);
  if (f.zoom !== 1) parts.push(`${formatZoom(f.zoom)} zoom`);
  if (f.size !== def.size) parts.push(SIZE_WORDS[f.size]);
  if ((f.fit === 'cover' || f.zoom > 1) && (f.x !== 50 || f.y !== 50)) parts.push(`moved (${Math.round(f.x)}% across, ${Math.round(f.y)}% down)`);
  return parts;
}

/** "1.5×" */
export function formatZoom(zoom: number): string {
  return `${Math.round(zoom * 100) / 100}×`;
}

/** One line for the editor / conflict dialog, e.g. "Big screen: fill, 1.5× zoom · Phones: hidden". */
export function describeImageDisplay(d: ImageDisplay | null | undefined): string {
  const r = resolveImageDisplay(d);
  if (isDefaultImageDisplay(r)) return 'Original framing';
  const stage = describeFrame(r.stage, DEFAULT_IMAGE_DISPLAY.stage);
  const phone = r.phone.show ? describeFrame(r.phone, DEFAULT_IMAGE_DISPLAY.phone) : ['hidden'];
  return `Big screen: ${stage.join(', ') || 'original'} · Phones: ${phone.join(', ') || 'original'}`;
}

/**
 * Switch a question's type, keeping whatever data is compatible (shared normalizeForType)
 * and restoring sensible points when moving from an unscored poll to a scored type.
 */
export function switchType(content: QuestionContent, type: QuestionType): QuestionContent {
  if (content.type === type) return content;
  // Pad to two options ourselves so normalizeForType never needs crypto.randomUUID (see newClientId).
  const padded = type === 'truefalse' && content.options.length < 2
    ? [...content.options, ...Array.from({ length: 2 - content.options.length }, () => newOption())]
    : content.options;
  const { options, points } = normalizeForType(type, { options: padded, points: content.points });
  const restoredPoints = content.type === 'poll' && type !== 'poll' && points === 0 ? DEFAULT_POINTS : points;
  return { ...content, type, options, points: restoredPoints };
}

/** Options that would be dropped (or relabelled) by switching to true/false. */
export function optionsLostBySwitchingToTrueFalse(content: QuestionContent): QuestionOption[] {
  const lost = content.options.slice(2).filter((o) => o.text.trim() || o.imageKey);
  const relabelled = content.options.slice(0, 2).filter((o) => (o.text.trim() && o.text.trim() !== 'True' && o.text.trim() !== 'False') || o.imageKey);
  return [...relabelled, ...lost];
}

export function issuesFor(id: string, content: QuestionContent): ValidationIssue[] {
  return validateQuestionForPublish({ id, ...content });
}

/** Issues grouped by field so inputs can show their own message. */
export function issuesByField(issues: readonly ValidationIssue[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const issue of issues) (out[issue.field] ??= []).push(issue.message);
  return out;
}

/** Project draft content into the player/projector shape used by the game-ui components. */
export function toPublicQuestion(id: string, content: QuestionContent, index: number, total: number, placeholderPrompt = 'Your question appears here'): PublicQuestion {
  return {
    id,
    index,
    total,
    type: content.type,
    prompt: content.prompt.trim() || placeholderPrompt,
    imageUrl: mediaUrl(content.imageKey),
    imageAlt: content.imageAlt,
    durationSec: content.durationSec,
    points: content.points,
    scored: isScored(content.type),
    imageDisplay: content.imageKey ? normalizeImageDisplay(content.imageDisplay) : null,
    options: content.options.map((o) => ({
      id: o.id,
      // Empty draft options get a visible placeholder so the preview doesn't show blank tiles.
      text: o.text.trim() || (o.imageKey ? '' : '(no text yet)'),
      imageUrl: mediaUrl(o.imageKey),
      imageAlt: o.imageAlt,
    })),
  };
}

export function correctOptionIds(content: QuestionContent): string[] {
  return isScored(content.type) ? content.options.filter((o) => o.isCorrect).map((o) => o.id) : [];
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

export function formatDuration(sec: number): string {
  if (sec < 60) return `${sec} seconds`;
  const min = Math.floor(sec / 60);
  const rest = sec % 60;
  const minLabel = `${min} minute${min === 1 ? '' : 's'}`;
  return rest ? `${minLabel} ${rest} seconds` : minLabel;
}

export function formatDurationShort(sec: number): string {
  return sec < 60 || sec % 60 ? `${sec} s` : `${sec / 60} min`;
}

const POINT_LABELS: Record<number, string> = {
  0: 'No points',
  500: 'Half points (500)',
  1000: 'Standard (1,000)',
  2000: 'Double points (2,000)',
};

export function pointsLabel(points: number): string {
  return POINT_LABELS[points] ?? `${points.toLocaleString('en')} points`;
}

export const ROLE_LABELS = { owner: 'Owner', host: 'Host', editor: 'Editor' } as const;

export const ROLE_DESCRIPTIONS = {
  editor: 'Can write and edit questions, upload images and duplicate the quiz. Can’t publish or start live games.',
  host: 'Everything an editor can do, plus publish the quiz and start live games from it.',
} as const;

export function canPublish(role: string): boolean {
  return role === 'owner' || role === 'host';
}

/** Path of the host control screen for a freshly created session. */
export function hostPath(created: SessionCreated): string {
  try {
    const url = new URL(created.hostUrl, window.location.origin);
    if (url.pathname.startsWith('/host/session/')) return url.pathname;
  } catch {
    /* fall through */
  }
  return `/host/session/${encodeURIComponent(created.sessionId)}`;
}

export function quizApi(quizId: string, suffix = ''): string {
  return `/api/quizzes/${encodeURIComponent(quizId)}${suffix}`;
}

/** Validation issues carried by a 422 publish error. */
export function extractIssues(details: unknown): ValidationIssue[] {
  const raw = (details as { issues?: unknown } | null | undefined)?.issues;
  return Array.isArray(raw)
    ? (raw.filter((i) => i && typeof i === 'object' && typeof (i as ValidationIssue).message === 'string') as ValidationIssue[])
    : [];
}

// ---------------------------------------------------------------------------
// Invites
// ---------------------------------------------------------------------------

export type InviteStatus = 'active' | 'expired' | 'revoked' | 'used_up';

export function inviteStatus(invite: InviteInfo, now = Date.now()): InviteStatus {
  if (invite.revokedAt !== null) return 'revoked';
  if (invite.expiresAt !== null && invite.expiresAt <= now) return 'expired';
  if (invite.maxUses !== null && invite.useCount >= invite.maxUses) return 'used_up';
  return invite.active ? 'active' : 'expired';
}

export const INVITE_EXPIRY_CHOICES: readonly { value: string; label: string; hours: number | null }[] = [
  { value: '24', label: '24 hours', hours: 24 },
  { value: '72', label: '3 days (72 hours)', hours: 72 },
  { value: '168', label: '7 days', hours: 168 },
  { value: '720', label: '30 days', hours: LIMITS.maxInviteHours },
  { value: 'never', label: 'Never', hours: null },
];

/** `expiresInHours` for an expiry choice: null means "never expires" (unknown values → 72). */
export function expiryHoursFor(value: string): number | null {
  const choice = INVITE_EXPIRY_CHOICES.find((c) => c.value === value);
  return choice ? choice.hours : 72;
}

/**
 * What the invite page offers:
 *  - 'join': not a member yet → Accept;
 *  - 'upgrade': an editor opening a host invite → "Upgrade to host" (redeeming upgrades, never downgrades);
 *  - 'member': redeeming would change nothing → straight to the editor.
 */
export function inviteRedeemMode(invite: Pick<InvitePreview, 'alreadyMember' | 'currentRole' | 'role'>): 'join' | 'upgrade' | 'member' {
  if (invite.currentRole === 'editor' && invite.role === 'host') return 'upgrade';
  if (invite.alreadyMember || invite.currentRole) return 'member';
  return 'join';
}
