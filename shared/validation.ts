/**
 * Input schemas (zod) + publish-time validation + question-type helpers.
 * Draft saves use the structural schemas (incomplete questions are allowed);
 * publishing runs validateQuizForPublish (complete, playable questions only).
 */
import { z } from 'zod';
import { CLIENT_ID_RE, DEFAULT_DURATION_SEC, DEFAULT_POINTS, LIMITS, MEDIA_KEY_RE, PIN_LENGTH, TRUE_FALSE_LABELS } from './constants.ts';
import { newClientId } from './ids.ts';
import { IMAGE_ZOOM, resolveImageDisplay } from './imageDisplay.ts';
import type { QuestionOption, QuestionType, ValidationIssue } from './types.ts';

// ---------------------------------------------------------------------------
// Text sanitation
// ---------------------------------------------------------------------------

// C0/C1 control chars (except \n and \t), zero-width + bidi override chars.
const STRIP_RE = new RegExp(
  '[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F-\\u009F\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2064\\uFEFF]',
  'g',
);

/** NFC-normalize and strip control / invisible characters. Keeps newlines. */
export function cleanText(s: string): string {
  return s.normalize('NFC').replace(STRIP_RE, '');
}

/** Single-line variant: also collapses whitespace runs and trims. */
export function cleanLine(s: string): string {
  return cleanText(s).replace(/\s+/g, ' ').trim();
}

const line = (max: number) => z.string().transform(cleanLine).pipe(z.string().max(max));
const text = (max: number) => z.string().transform((s) => cleanText(s).trim()).pipe(z.string().max(max));

// ---------------------------------------------------------------------------
// Primitive schemas
// ---------------------------------------------------------------------------

export const questionTypeSchema = z.enum(['single', 'multi', 'truefalse', 'poll']);
export const collaboratorRoleSchema = z.enum(['host', 'editor']);
export const clientIdSchema = z.string().regex(CLIENT_ID_RE, 'Invalid id');
export const mediaKeySchema = z.string().regex(MEDIA_KEY_RE, 'Invalid media key');

export const emailSchema = z
  .string()
  .transform((s) => s.trim().toLowerCase())
  .pipe(z.string().max(LIMITS.emailMax).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Enter a valid email address'));

export const passwordSchema = z
  .string()
  .min(LIMITS.passwordMin, `Password must be at least ${LIMITS.passwordMin} characters`)
  .max(LIMITS.passwordMax);

export const displayNameSchema = line(LIMITS.displayName).pipe(z.string().min(1, 'Name is required'));

export const registerSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  displayName: displayNameSchema,
  /** Required only when the server sets SIGNUP_CODE (private deployments). */
  signupCode: z.string().max(200).optional(),
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(LIMITS.passwordMax),
});

export const pinSchema = z.string().regex(new RegExp(`^\\d{${PIN_LENGTH}}$`), 'PIN must be 6 digits');

export const nicknameSchema = z
  .string()
  .transform(cleanLine)
  .pipe(
    z
      .string()
      .min(LIMITS.nicknameMin, `Nickname must be at least ${LIMITS.nicknameMin} characters`)
      .max(LIMITS.nicknameMax, `Nickname must be at most ${LIMITS.nicknameMax} characters`)
      .regex(/^[\p{L}\p{N}\p{M} ._'!?&+-]+$/u, 'Use letters, numbers, spaces and simple punctuation'),
  );

/** Case/width-insensitive key used for nickname uniqueness. */
export function nicknameKey(nickname: string): string {
  return cleanLine(nickname).normalize('NFKC').toLowerCase();
}

// ---------------------------------------------------------------------------
// Quiz editing schemas
// ---------------------------------------------------------------------------

export const quizMetaInputSchema = z.object({
  title: line(LIMITS.quizTitle),
  description: text(LIMITS.quizDescription),
  baseRevision: z.number().int().min(0),
});

export const createQuizSchema = z.object({
  title: line(LIMITS.quizTitle).optional(),
  description: text(LIMITS.quizDescription).optional(),
});

export const questionOptionSchema = z.object({
  id: clientIdSchema,
  text: line(LIMITS.optionText),
  imageKey: mediaKeySchema.nullable(),
  imageAlt: line(LIMITS.imageAlt),
  isCorrect: z.boolean(),
});

const imageFrameShape = {
  fit: z.enum(['contain', 'cover']),
  zoom: z.number().min(IMAGE_ZOOM.min).max(IMAGE_ZOOM.max),
  x: z.number().min(0).max(100),
  y: z.number().min(0).max(100),
};

/** Image framing for the big screen and phones (shared/imageDisplay.ts). */
export const imageDisplaySchema = z
  .object({
    stage: z.object({ ...imageFrameShape, size: z.enum(['small', 'medium', 'large', 'xlarge']) }),
    phone: z.object({ ...imageFrameShape, size: z.enum(['small', 'medium', 'large']), show: z.boolean() }),
  })
  .transform((d) => resolveImageDisplay(d));

export const questionInputSchema = z
  .object({
    type: questionTypeSchema,
    prompt: text(LIMITS.prompt),
    imageKey: mediaKeySchema.nullable(),
    imageAlt: line(LIMITS.imageAlt),
    durationSec: z.number().int().min(LIMITS.minDurationSec).max(LIMITS.maxDurationSec),
    points: z.number().int().min(LIMITS.minPoints).max(LIMITS.maxPoints),
    explanation: text(LIMITS.explanation),
    options: z.array(questionOptionSchema).max(LIMITS.maxOptions),
    /** Omitted = keep the stored value; null = reset to the original look. */
    imageDisplay: imageDisplaySchema.nullable().optional(),
    baseRevision: z.number().int().min(0),
  })
  .superRefine((q, ctx) => {
    const ids = new Set<string>();
    q.options.forEach((o, i) => {
      if (ids.has(o.id)) ctx.addIssue({ code: 'custom', path: ['options', i, 'id'], message: 'Duplicate option id' });
      ids.add(o.id);
    });
  })
  .transform((q) => ({ ...q, ...normalizeForType(q.type, q) }));

export const createQuestionSchema = z.object({
  type: questionTypeSchema.default('single'),
  /** Insert after this question; null/omitted = append at the end. */
  afterQuestionId: clientIdSchema.nullable().optional(),
});

export const reorderSchema = z.object({
  questionIds: z.array(clientIdSchema).max(LIMITS.maxQuestions),
});

export const inviteCreateSchema = z.object({
  role: collaboratorRoleSchema.default('editor'),
  label: line(LIMITS.inviteLabel).default(''),
  /** null = never expires */
  expiresInHours: z.number().int().min(1).max(LIMITS.maxInviteHours).nullable().default(72),
  /** null = unlimited */
  maxUses: z.number().int().min(1).max(LIMITS.maxInviteUses).nullable().default(null),
});

export const themeNameSchema = z.enum(['classic', 'christmas']);

export const createSessionSchema = z.object({
  /** Defaults to the latest published version. */
  snapshotVersion: z.number().int().min(1).optional(),
  /** Look for everyone in this game; defaults to the server's resolved default theme. */
  theme: themeNameSchema.optional(),
});

// ---------------------------------------------------------------------------
// Live game schemas
// ---------------------------------------------------------------------------

export const playerJoinSchema = z.object({ pin: pinSchema, nickname: nicknameSchema });

export const playerResumeSchema = z.object({
  sessionId: clientIdSchema,
  playerId: clientIdSchema,
  reconnectToken: z.string().min(16).max(128),
});

export const answerSubmitSchema = z.object({
  sessionId: clientIdSchema,
  questionIndex: z.number().int().min(0).max(LIMITS.maxQuestions),
  optionIds: z.array(clientIdSchema).min(1).max(LIMITS.maxOptions),
  submissionId: clientIdSchema,
});

// ---------------------------------------------------------------------------
// Question-type helpers (used by editor UI and server normalization)
// ---------------------------------------------------------------------------

export function blankOption(text = ''): QuestionOption {
  return { id: newClientId(), text, imageKey: null, imageAlt: '', isCorrect: false };
}

/** Default options for a freshly created question of `type`. */
export function defaultOptionsFor(type: QuestionType): QuestionOption[] {
  if (type === 'truefalse') {
    return TRUE_FALSE_LABELS.map((label, i) => ({ ...blankOption(label), isCorrect: i === 0 }));
  }
  return [blankOption(), blankOption(), blankOption(), blankOption()];
}

export function defaultQuestionFields(type: QuestionType) {
  return {
    type,
    prompt: '',
    imageKey: null as string | null,
    imageAlt: '',
    durationSec: DEFAULT_DURATION_SEC,
    points: type === 'poll' ? 0 : DEFAULT_POINTS,
    explanation: '',
    options: defaultOptionsFor(type),
  };
}

/**
 * Coerce options/points so they are consistent with `type`:
 *  - truefalse: exactly two options labelled True/False (ids & correctness kept when possible)
 *  - single: at most one correct option (first one wins)
 *  - poll: no correct options, 0 points
 * Used on every save (server) and when the editor switches type (client).
 */
export function normalizeForType(
  type: QuestionType,
  q: { options: QuestionOption[]; points: number },
): { options: QuestionOption[]; points: number } {
  let options = q.options.map((o) => ({ ...o }));
  let points = q.points;
  if (type === 'truefalse') {
    const next: QuestionOption[] = TRUE_FALSE_LABELS.map((label, i) => {
      const existing = options[i];
      return existing
        ? { ...existing, text: label, imageKey: null, imageAlt: '' }
        : { ...blankOption(label) };
    });
    const firstCorrect = next.findIndex((o) => o.isCorrect);
    next.forEach((o, i) => (o.isCorrect = i === (firstCorrect === -1 ? 0 : firstCorrect)));
    options = next;
  } else if (type === 'single') {
    let seen = false;
    options.forEach((o) => {
      if (o.isCorrect && !seen) seen = true;
      else o.isCorrect = false;
    });
  } else if (type === 'poll') {
    options.forEach((o) => (o.isCorrect = false));
    points = 0;
  }
  return { options, points };
}

export function isScored(type: QuestionType): boolean {
  return type !== 'poll';
}

// ---------------------------------------------------------------------------
// Publish-time validation
// ---------------------------------------------------------------------------

export interface ValidatableQuestion {
  id: string;
  type: QuestionType;
  prompt: string;
  imageKey: string | null;
  durationSec: number;
  points: number;
  options: QuestionOption[];
}

export function validateQuestionForPublish(q: ValidatableQuestion): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const add = (field: string, message: string) => issues.push({ questionId: q.id, field, message });

  if (!q.prompt.trim()) add('prompt', 'Add the question text');
  if (q.durationSec < LIMITS.minDurationSec || q.durationSec > LIMITS.maxDurationSec)
    add('durationSec', `Timer must be ${LIMITS.minDurationSec}-${LIMITS.maxDurationSec} seconds`);

  const correct = q.options.filter((o) => o.isCorrect).length;
  if (q.type === 'truefalse') {
    if (q.options.length !== 2) add('options', 'True/false needs exactly two options');
    if (correct !== 1) add('options', 'Mark either True or False as correct');
  } else {
    if (q.options.length < LIMITS.minOptions) add('options', `Add at least ${LIMITS.minOptions} answer options`);
    if (q.options.length > LIMITS.maxOptions) add('options', `Use at most ${LIMITS.maxOptions} answer options`);
    q.options.forEach((o, i) => {
      if (!o.text.trim() && !o.imageKey) add(`options.${i}`, `Option ${i + 1} needs text or an image`);
    });
    if (q.type === 'single' && correct !== 1) add('options', 'Mark exactly one correct answer');
    if (q.type === 'multi' && correct < 1) add('options', 'Mark at least one correct answer');
    if (q.type === 'poll' && correct !== 0) add('options', 'Polls have no correct answer');
  }
  if (q.type === 'poll' && q.points !== 0) add('points', 'Polls are unscored');
  return issues;
}

export function validateQuizForPublish(quiz: { title: string; questions: ValidatableQuestion[] }): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!quiz.title.trim()) issues.push({ questionId: null, field: 'title', message: 'Give the quiz a title' });
  if (quiz.questions.length === 0) issues.push({ questionId: null, field: 'questions', message: 'Add at least one question' });
  if (quiz.questions.length > LIMITS.maxQuestions)
    issues.push({ questionId: null, field: 'questions', message: `A quiz can have at most ${LIMITS.maxQuestions} questions` });
  for (const q of quiz.questions) issues.push(...validateQuestionForPublish(q));
  return issues;
}

/** Flatten zod issues into a compact, client-friendly shape. */
export function formatZodError(err: z.ZodError): { path: string; message: string }[] {
  return err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
}
