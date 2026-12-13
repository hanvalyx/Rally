/**
 * Quiz authorization — the single source of truth for who may do what.
 *
 * | capability     | owner | host (collab) | editor (collab) |
 * |----------------|-------|---------------|-----------------|
 * | view           |   ✓   |       ✓       |        ✓        |
 * | edit           |   ✓   |       ✓       |        ✓        |
 * | duplicate      |   ✓   |       ✓       |        ✓        |
 * | publish        |   ✓   |       ✓       |                 |
 * | launch         |   ✓   |       ✓       |                 |
 * | manage_access  |   ✓   |               |                 |
 * | delete         |   ✓   |               |                 |
 *
 * Controlling a live session is separate: only the session's host_id user may (see game manager).
 * Users with no role get 404 (existence is not leaked); users lacking a capability get 403.
 */
import type { DB } from '../db/db.ts';
import { one } from '../db/db.ts';
import { forbidden, notFound } from '../lib/http.ts';
import type { QuizCapability, QuizRole } from '../../shared/types.ts';

export const CAPABILITIES: Record<QuizRole, readonly QuizCapability[]> = {
  owner: ['view', 'edit', 'duplicate', 'publish', 'launch', 'manage_access', 'delete'],
  host: ['view', 'edit', 'duplicate', 'publish', 'launch'],
  editor: ['view', 'edit', 'duplicate'],
};

export function can(role: QuizRole | null, capability: QuizCapability): boolean {
  return role !== null && CAPABILITIES[role].includes(capability);
}

/** Role of `userId` on a non-deleted quiz, or null (no access / missing / deleted). */
export function getQuizRole(db: DB, userId: string, quizId: string): QuizRole | null {
  const quiz = one<{ owner_id: string }>(db, 'SELECT owner_id FROM quizzes WHERE id = ? AND deleted_at IS NULL', quizId);
  if (!quiz) return null;
  if (quiz.owner_id === userId) return 'owner';
  const collab = one<{ role: QuizRole }>(db, 'SELECT role FROM quiz_collaborators WHERE quiz_id = ? AND user_id = ?', quizId, userId);
  return collab?.role ?? null;
}

/** Throws 404 when the user has no access, 403 when the role lacks the capability. Returns the role. */
export function requireQuizCapability(db: DB, userId: string, quizId: string, capability: QuizCapability): QuizRole {
  const role = getQuizRole(db, userId, quizId);
  if (!role) throw notFound('Quiz not found');
  if (!can(role, capability)) throw forbidden(`Your role (${role}) cannot ${capability.replace('_', ' ')} this quiz`);
  return role;
}
