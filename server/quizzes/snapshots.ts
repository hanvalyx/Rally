/**
 * Published snapshots: immutable JSON copies of a quiz used by live sessions.
 * Editing the draft afterwards never changes an existing snapshot.
 */
import type { DB } from '../db/db.ts';
import { one, run, tx } from '../db/db.ts';
import { newId } from '../lib/crypto.ts';
import { unprocessable } from '../lib/http.ts';
import { validateQuizForPublish } from '../../shared/validation.ts';
import type { Question, QuizSnapshot, SnapshotQuestion, ValidationIssue } from '../../shared/types.ts';
import { loadQuestions, requireQuizRow } from './repo.ts';

/**
 * Strip draft-only fields (revision, position, author) to produce a snapshot question.
 * imageDisplay is always written (null = original look); snapshots published before it existed
 * simply lack the field, which readers treat as null.
 */
export function toSnapshotQuestion(q: Question): SnapshotQuestion {
  return {
    id: q.id,
    type: q.type,
    prompt: q.prompt,
    imageKey: q.imageKey,
    imageAlt: q.imageAlt,
    durationSec: q.durationSec,
    points: q.points,
    explanation: q.explanation,
    options: q.options.map((o) => ({ id: o.id, text: o.text, imageKey: o.imageKey, imageAlt: o.imageAlt, isCorrect: o.isCorrect })),
    imageDisplay: q.imageKey ? (q.imageDisplay ?? null) : null,
  };
}

export function buildSnapshot(args: {
  quizId: string;
  version: number;
  title: string;
  description: string;
  publishedAt: number;
  questions: Question[];
}): QuizSnapshot {
  return {
    quizId: args.quizId,
    version: args.version,
    title: args.title,
    description: args.description,
    publishedAt: args.publishedAt,
    questions: args.questions.map(toSnapshotQuestion),
  };
}

/** Publish-time issues for the current draft (empty = publishable). */
export function validateDraft(db: DB, quizId: string): ValidationIssue[] {
  const quiz = requireQuizRow(db, quizId);
  return validateQuizForPublish({ title: quiz.title, questions: loadQuestions(db, quizId) });
}

export interface PublishResult {
  snapshotId: string;
  version: number;
  publishedAt: number;
  snapshot: QuizSnapshot;
}

/**
 * Validate and publish the draft atomically: writes quiz_snapshots (version = previous + 1),
 * sets published_version and clears has_unpublished_changes. Throws 422 { issues } if invalid.
 */
export function publishQuiz(db: DB, quizId: string, userId: string, now = Date.now()): PublishResult {
  return tx(db, () => {
    const quiz = requireQuizRow(db, quizId);
    const questions = loadQuestions(db, quizId);
    const issues = validateQuizForPublish({ title: quiz.title, questions });
    if (issues.length > 0) throw unprocessable('Fix these issues before publishing', { issues });

    const latest = one<{ v: number | null }>(db, 'SELECT MAX(version) AS v FROM quiz_snapshots WHERE quiz_id = ?', quizId)?.v ?? 0;
    const version = Math.max(latest, quiz.published_version ?? 0) + 1;
    const snapshot = buildSnapshot({ quizId, version, title: quiz.title, description: quiz.description, publishedAt: now, questions });
    const snapshotId = newId();
    run(
      db,
      'INSERT INTO quiz_snapshots (id, quiz_id, version, content, published_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      snapshotId,
      quizId,
      version,
      JSON.stringify(snapshot),
      userId,
      now,
    );
    run(db, 'UPDATE quizzes SET published_version = ?, has_unpublished_changes = 0, updated_at = ? WHERE id = ?', version, now, quizId);
    return { snapshotId, version, publishedAt: now, snapshot };
  });
}

export interface StoredSnapshot {
  id: string;
  quizId: string;
  version: number;
  createdAt: number;
  snapshot: QuizSnapshot;
}

/**
 * Load a stored snapshot: a specific `version`, or the latest when omitted. null if none.
 * Does not check access or soft-deletion (sessions keep working for deleted quizzes).
 */
export function loadSnapshot(db: DB, quizId: string, version?: number): StoredSnapshot | null {
  const row =
    version === undefined
      ? one<SnapshotRow>(db, 'SELECT * FROM quiz_snapshots WHERE quiz_id = ? ORDER BY version DESC LIMIT 1', quizId)
      : one<SnapshotRow>(db, 'SELECT * FROM quiz_snapshots WHERE quiz_id = ? AND version = ?', quizId, version);
  return row ? toStored(row) : null;
}

/** Load a snapshot by its primary key (game_sessions.snapshot_id). */
export function loadSnapshotById(db: DB, snapshotId: string): StoredSnapshot | null {
  const row = one<SnapshotRow>(db, 'SELECT * FROM quiz_snapshots WHERE id = ?', snapshotId);
  return row ? toStored(row) : null;
}

interface SnapshotRow {
  id: string;
  quiz_id: string;
  version: number;
  content: string;
  created_at: number;
}

function toStored(row: SnapshotRow): StoredSnapshot {
  return {
    id: row.id,
    quizId: row.quiz_id,
    version: row.version,
    createdAt: row.created_at,
    snapshot: JSON.parse(row.content) as QuizSnapshot,
  };
}
