/**
 * Quiz data access: row shapes, row -> DTO serializers and the small mutation helpers
 * shared by the quiz routes, duplication and publishing.
 *
 * All helpers are synchronous so they can run inside `tx()`.
 */
import type { DB } from '../db/db.ts';
import { all, one, run } from '../db/db.ts';
import { HttpError } from '../lib/http.ts';
import { LIMITS } from '../../shared/constants.ts';
import { isDefaultImageDisplay, resolveImageDisplay } from '../../shared/imageDisplay.ts';
import type {
  ImageDisplay,
  Question,
  QuestionOption,
  QuestionType,
  QuizDraft,
  QuizMeta,
  QuizRole,
  QuizStatus,
  QuizSummary,
} from '../../shared/types.ts';

// ---------------------------------------------------------------------------
// Row shapes (column names as stored)
// ---------------------------------------------------------------------------

export interface QuizRow {
  id: string;
  owner_id: string;
  title: string;
  description: string;
  meta_revision: number;
  structure_revision: number;
  published_version: number | null;
  has_unpublished_changes: number;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

export interface QuestionRow {
  id: string;
  quiz_id: string;
  position: number;
  type: QuestionType;
  prompt: string;
  image_key: string | null;
  image_alt: string;
  duration_sec: number;
  points: number;
  explanation: string;
  /** JSON ImageDisplay (migration 005); NULL = the original look. */
  image_display: string | null;
  revision: number;
  updated_by: string | null;
  created_at: number;
  updated_at: number;
}

interface QuestionRowWithAuthor extends QuestionRow {
  updated_by_name: string | null;
}

export interface OptionRow {
  question_id: string;
  id: string;
  position: number;
  text: string;
  image_key: string | null;
  image_alt: string;
  is_correct: number;
}

/** Content fields of a question (everything the author controls). */
export interface QuestionContent {
  type: QuestionType;
  prompt: string;
  imageKey: string | null;
  imageAlt: string;
  durationSec: number;
  points: number;
  explanation: string;
  options: QuestionOption[];
  /** Image framing; omitted / null = the original look. Stored as null when there is no image. */
  imageDisplay?: ImageDisplay | null;
}

// ---------------------------------------------------------------------------
// Serializers
// ---------------------------------------------------------------------------

export function quizStatus(row: Pick<QuizRow, 'published_version'>): QuizStatus {
  return row.published_version === null ? 'draft' : 'published';
}

export function toOption(row: OptionRow): QuestionOption {
  return {
    id: row.id,
    text: row.text,
    imageKey: row.image_key,
    imageAlt: row.image_alt,
    isCorrect: row.is_correct === 1,
  };
}

/**
 * questions.image_display -> ImageDisplay. NULL, unreadable JSON and settings equal to the
 * original look all come back as null, so existing questions are untouched.
 */
export function parseImageDisplay(json: string | null | undefined): ImageDisplay | null {
  if (!json) return null;
  try {
    const raw: unknown = JSON.parse(json);
    if (!raw || typeof raw !== 'object') return null;
    const d = resolveImageDisplay(raw as Parameters<typeof resolveImageDisplay>[0]);
    return isDefaultImageDisplay(d) ? null : d;
  } catch {
    return null;
  }
}

/** ImageDisplay -> questions.image_display: null for the original look (or no settings). */
export function serializeImageDisplay(d: ImageDisplay | null | undefined): string | null {
  if (!d || isDefaultImageDisplay(d)) return null;
  return JSON.stringify(resolveImageDisplay(d));
}

/**
 * image_display to store on a question PUT:
 *  - no image -> null (the settings belong to a picture);
 *  - imageDisplay omitted (an older client) -> keep the stored value, unless the picture was
 *    replaced (framing made for another picture would crop the new one oddly) -> null;
 *  - null -> null (reset to the original look);
 *  - object -> stored resolved (null when it equals the original look).
 */
export function nextImageDisplayColumn(
  stored: Pick<QuestionRow, 'image_key' | 'image_display'>,
  input: { imageKey: string | null; imageDisplay?: ImageDisplay | null },
): string | null {
  if (!input.imageKey) return null;
  if (input.imageDisplay === undefined) return input.imageKey === stored.image_key ? (stored.image_display ?? null) : null;
  return serializeImageDisplay(input.imageDisplay);
}

function toQuestion(row: QuestionRowWithAuthor, options: QuestionOption[]): Question {
  return {
    id: row.id,
    type: row.type,
    prompt: row.prompt,
    imageKey: row.image_key,
    imageAlt: row.image_alt,
    durationSec: row.duration_sec,
    points: row.points,
    explanation: row.explanation,
    imageDisplay: row.image_key ? parseImageDisplay(row.image_display) : null,
    revision: row.revision,
    position: row.position,
    options,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by ? { userId: row.updated_by, displayName: row.updated_by_name ?? 'Former collaborator' } : null,
  };
}

export function toQuizMeta(row: QuizRow): QuizMeta {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    metaRevision: row.meta_revision,
    hasUnpublishedChanges: row.has_unpublished_changes === 1,
    updatedAt: row.updated_at,
  };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** Non-deleted quiz row, or undefined. */
export function getQuizRow(db: DB, quizId: string): QuizRow | undefined {
  return one<QuizRow>(db, 'SELECT * FROM quizzes WHERE id = ? AND deleted_at IS NULL', quizId);
}

/** Like getQuizRow but throws 404 (callers have usually checked access already). */
export function requireQuizRow(db: DB, quizId: string): QuizRow {
  const row = getQuizRow(db, quizId);
  if (!row) throw new HttpError(404, 'not_found', 'Quiz not found');
  return row;
}

const QUESTION_SELECT = `SELECT q.*, u.display_name AS updated_by_name
  FROM questions q LEFT JOIN users u ON u.id = q.updated_by`;

/** All questions of a quiz ordered by position, options ordered by position. */
export function loadQuestions(db: DB, quizId: string): Question[] {
  const rows = all<QuestionRowWithAuthor>(db, `${QUESTION_SELECT} WHERE q.quiz_id = ? ORDER BY q.position, q.created_at`, quizId);
  const optionRows = all<OptionRow>(
    db,
    `SELECT o.* FROM options o JOIN questions q ON q.id = o.question_id
     WHERE q.quiz_id = ? ORDER BY o.question_id, o.position`,
    quizId,
  );
  const byQuestion = new Map<string, QuestionOption[]>();
  for (const o of optionRows) {
    let list = byQuestion.get(o.question_id);
    if (!list) byQuestion.set(o.question_id, (list = []));
    list.push(toOption(o));
  }
  return rows.map((r) => toQuestion(r, byQuestion.get(r.id) ?? []));
}

/** One question (scoped to its quiz), or null. */
export function loadQuestion(db: DB, quizId: string, questionId: string): Question | null {
  const row = one<QuestionRowWithAuthor>(db, `${QUESTION_SELECT} WHERE q.id = ? AND q.quiz_id = ?`, questionId, quizId);
  if (!row) return null;
  const options = all<OptionRow>(db, 'SELECT * FROM options WHERE question_id = ? ORDER BY position', questionId).map(toOption);
  return toQuestion(row, options);
}

/** Question row scoped to its quiz, or a 404. */
export function requireQuestionRow(db: DB, quizId: string, questionId: string): QuestionRow {
  const row = one<QuestionRow>(db, 'SELECT * FROM questions WHERE id = ? AND quiz_id = ?', questionId, quizId);
  if (!row) throw new HttpError(404, 'not_found', 'Question not found');
  return row;
}

/** Question ids in display order. */
export function questionOrder(db: DB, quizId: string): string[] {
  return all<{ id: string }>(db, 'SELECT id FROM questions WHERE quiz_id = ? ORDER BY position, created_at', quizId).map((r) => r.id);
}

export function loadQuizMeta(db: DB, quizId: string): QuizMeta {
  return toQuizMeta(requireQuizRow(db, quizId));
}

/** Full editable draft as seen by a user with `role`. */
export function loadQuizDraft(db: DB, quizId: string, role: QuizRole): QuizDraft {
  const row = one<QuizRow & { owner_name: string }>(
    db,
    `SELECT q.*, u.display_name AS owner_name FROM quizzes q JOIN users u ON u.id = q.owner_id
     WHERE q.id = ? AND q.deleted_at IS NULL`,
    quizId,
  );
  if (!row) throw new HttpError(404, 'not_found', 'Quiz not found');
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    metaRevision: row.meta_revision,
    structureRevision: row.structure_revision,
    status: quizStatus(row),
    publishedVersion: row.published_version,
    hasUnpublishedChanges: row.has_unpublished_changes === 1,
    role,
    ownerId: row.owner_id,
    ownerName: row.owner_name,
    questions: loadQuestions(db, quizId),
    updatedAt: row.updated_at,
  };
}

/** Quizzes the user owns or collaborates on (non-deleted), most recently updated first. */
export function listQuizSummaries(db: DB, userId: string): QuizSummary[] {
  const rows = all<QuizRow & { owner_name: string; role: QuizRole; question_count: number }>(
    db,
    `SELECT q.*, u.display_name AS owner_name,
            CASE WHEN q.owner_id = ? THEN 'owner' ELSE c.role END AS role,
            (SELECT COUNT(*) FROM questions qq WHERE qq.quiz_id = q.id) AS question_count
     FROM quizzes q
     JOIN users u ON u.id = q.owner_id
     LEFT JOIN quiz_collaborators c ON c.quiz_id = q.id AND c.user_id = ?
     WHERE q.deleted_at IS NULL AND (q.owner_id = ? OR c.user_id IS NOT NULL)
     ORDER BY q.updated_at DESC, q.created_at DESC`,
    userId,
    userId,
    userId,
  );
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    description: r.description,
    role: r.role,
    status: quizStatus(r),
    hasUnpublishedChanges: r.has_unpublished_changes === 1,
    publishedVersion: r.published_version,
    questionCount: Number(r.question_count),
    ownerName: r.owner_name,
    updatedAt: r.updated_at,
    createdAt: r.created_at,
  }));
}

export function countQuestions(db: DB, quizId: string): number {
  return Number(one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM questions WHERE quiz_id = ?', quizId)?.n ?? 0);
}

// ---------------------------------------------------------------------------
// Writes (call inside tx)
// ---------------------------------------------------------------------------

/** Throws 422 when the quiz is already at the question limit. */
export function assertRoomForQuestion(db: DB, quizId: string): void {
  if (countQuestions(db, quizId) >= LIMITS.maxQuestions) {
    throw new HttpError(422, 'question_limit', `A quiz can have at most ${LIMITS.maxQuestions} questions`);
  }
}

/** Persist positions 0..n-1 in the given order (only rows whose position changed are touched). */
export function writeOrder(db: DB, quizId: string, orderedIds: readonly string[]): void {
  const stmt = db.prepare('UPDATE questions SET position = ? WHERE id = ? AND quiz_id = ? AND position <> ?');
  orderedIds.forEach((id, i) => stmt.run(i, id, quizId, i));
}

/** Replace all options of a question, positions following array order. */
export function replaceOptions(db: DB, questionId: string, options: readonly QuestionOption[]): void {
  run(db, 'DELETE FROM options WHERE question_id = ?', questionId);
  const stmt = db.prepare(
    'INSERT INTO options (question_id, id, position, text, image_key, image_alt, is_correct) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  options.forEach((o, i) => stmt.run(questionId, o.id, i, o.text, o.imageKey, o.imageAlt, o.isCorrect ? 1 : 0));
}

/** Insert a brand-new question row (revision 1) plus its options. */
export function insertQuestion(
  db: DB,
  args: { id: string; quizId: string; position: number; content: QuestionContent; userId: string; now: number },
): void {
  const { id, quizId, position, content: c, userId, now } = args;
  run(
    db,
    `INSERT INTO questions (id, quiz_id, position, type, prompt, image_key, image_alt, duration_sec, points, explanation,
                            image_display, revision, updated_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    id,
    quizId,
    position,
    c.type,
    c.prompt,
    c.imageKey,
    c.imageAlt,
    c.durationSec,
    c.points,
    c.explanation,
    c.imageKey ? serializeImageDisplay(c.imageDisplay) : null,
    userId,
    now,
    now,
  );
  replaceOptions(db, id, c.options);
}

/**
 * Record a content change on the quiz: bump updated_at, flag unpublished changes and
 * optionally bump the structure and/or meta revision. Returns the resulting revisions.
 */
export function touchQuiz(
  db: DB,
  quizId: string,
  opts: { structure?: boolean; meta?: boolean; now?: number } = {},
): { structureRevision: number; metaRevision: number; updatedAt: number } {
  const now = opts.now ?? Date.now();
  const row = one<{ structure_revision: number; meta_revision: number }>(
    db,
    `UPDATE quizzes
        SET updated_at = ?, has_unpublished_changes = 1,
            structure_revision = structure_revision + ?, meta_revision = meta_revision + ?
      WHERE id = ?
      RETURNING structure_revision, meta_revision`,
    now,
    opts.structure ? 1 : 0,
    opts.meta ? 1 : 0,
    quizId,
  );
  if (!row) throw new HttpError(404, 'not_found', 'Quiz not found');
  return { structureRevision: row.structure_revision, metaRevision: row.meta_revision, updatedAt: now };
}

/** Image keys referenced by a question (prompt image + option images). */
export function referencedImageKeys(q: Pick<QuestionContent, 'imageKey' | 'options'>): string[] {
  const keys = new Set<string>();
  if (q.imageKey) keys.add(q.imageKey);
  for (const o of q.options) if (o.imageKey) keys.add(o.imageKey);
  return [...keys];
}

/**
 * Upload ownership: every referenced image key must be a media row uploaded to THIS quiz.
 * Unknown or foreign keys -> 400 (prevents hot-linking another quiz's private uploads).
 */
export function assertMediaOwned(db: DB, quizId: string, keys: readonly string[]): void {
  for (const key of keys) {
    const owned = one<{ ok: number }>(db, 'SELECT 1 AS ok FROM media WHERE key = ? AND quiz_id = ?', key, quizId);
    if (!owned) throw new HttpError(400, 'invalid_media', 'An image was not uploaded to this quiz. Please upload it again.', { key });
  }
}
