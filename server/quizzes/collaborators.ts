/**
 * Quiz collaborators: listing and removal (incl. a collaborator leaving on their own).
 * Removal takes effect immediately: the row is deleted (so every later HTTP request is 404)
 * and the user's editor sockets get `editor:access_revoked` and are pulled out of the room.
 * A revocation row is recorded too, so invite links created before the removal no longer work
 * for that user (neither to rejoin nor, once re-invited, to upgrade); coming back needs a new invite.
 */
import type { AppContext } from '../context.ts';
import { all, one, run, tx } from '../db/db.ts';
import { badRequest, notFound } from '../lib/http.ts';
import type { Collaborator, CollaboratorRole, QuizRole } from '../../shared/types.ts';
import { revokeEditorAccess } from '../realtime/editorNamespace.ts';
import { requireQuizCapability } from './permissions.ts';
import { requireQuizRow } from './repo.ts';

/** Owner first, then collaborators in the order they joined. Emails only for the owner's eyes. */
export function listCollaborators(ctx: Pick<AppContext, 'db'>, quizId: string, viewerRole: QuizRole): Collaborator[] {
  const { db } = ctx;
  const quiz = requireQuizRow(db, quizId);
  const showEmail = viewerRole === 'owner';
  const owner = one<{ id: string; email: string; display_name: string }>(db, 'SELECT id, email, display_name FROM users WHERE id = ?', quiz.owner_id);
  const rows = all<{ user_id: string; role: CollaboratorRole; created_at: number; email: string; display_name: string }>(
    db,
    `SELECT c.user_id, c.role, c.created_at, u.email, u.display_name
       FROM quiz_collaborators c JOIN users u ON u.id = c.user_id
      WHERE c.quiz_id = ?
      ORDER BY c.created_at, u.display_name`,
    quizId,
  );
  const list: Collaborator[] = [];
  if (owner) {
    list.push({
      userId: owner.id,
      displayName: owner.display_name,
      role: 'owner',
      addedAt: quiz.created_at,
      ...(showEmail ? { email: owner.email } : {}),
    });
  }
  for (const r of rows) {
    list.push({
      userId: r.user_id,
      displayName: r.display_name,
      role: r.role,
      addedAt: r.created_at,
      ...(showEmail ? { email: r.email } : {}),
    });
  }
  return list;
}

/**
 * Remove `targetUserId` from the quiz. Owners may remove anyone but themselves;
 * collaborators may only remove themselves (leave). Throws 404/403/400 accordingly.
 */
export function removeCollaborator(ctx: AppContext, quizId: string, actorId: string, targetUserId: string): void {
  const { db } = ctx;
  const isSelf = actorId === targetUserId;
  const actorRole = isSelf
    ? requireQuizCapability(db, actorId, quizId, 'view')
    : requireQuizCapability(db, actorId, quizId, 'manage_access');
  if (isSelf && actorRole === 'owner') throw badRequest('The owner cannot leave their own quiz');

  const quiz = requireQuizRow(db, quizId);
  if (targetUserId === quiz.owner_id) throw badRequest('The owner cannot be removed');
  tx(db, () => {
    const result = run(db, 'DELETE FROM quiz_collaborators WHERE quiz_id = ? AND user_id = ?', quizId, targetUserId);
    if (Number(result.changes) === 0) throw notFound('Collaborator not found');
    // Remember the removal so invites that already exist cannot bring them back (invites/service.ts).
    run(
      db,
      `INSERT INTO quiz_access_revocations (quiz_id, user_id, revoked_by, revoked_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (quiz_id, user_id) DO UPDATE SET revoked_by = excluded.revoked_by, revoked_at = excluded.revoked_at`,
      quizId,
      targetUserId,
      actorId,
      Date.now(),
    );
  });
  revokeEditorAccess(ctx, quizId, targetUserId);
}
