/**
 * Collaboration invites.
 *  - token = 32 random bytes (base64url); only its SHA-256 is stored, the plaintext is returned once.
 *  - preview never consumes a use.
 *  - redeem is atomic (BEGIN IMMEDIATE): validity check + use_count increment + membership write.
 *  - redeem adds or upgrades a collaborator, never downgrades; the owner redeeming is a no-op.
 *    Re-redeeming by an existing member with the same or a higher role is also a no-op and does
 *    NOT consume a use (so a single-use link cannot be burnt by someone who already has access).
 *  - a collaborator who was removed (or left) cannot come back through an invite that existed at
 *    the time (quiz_access_revocations); preview says 'revoked' and redeem is 410 for them only.
 *    That stays true after they rejoin through a newer invite: an old link cannot upgrade them
 *    either (e.g. an old host link after the owner re-invited them as an editor).
 */
import type { DB } from '../db/db.ts';
import { all, one, run, tx } from '../db/db.ts';
import { newId, randomToken, sha256 } from '../lib/crypto.ts';
import { HttpError } from '../lib/http.ts';
import type { CollaboratorRole, InviteInfo, InvitePreview, QuizRole } from '../../shared/types.ts';

export interface InviteRow {
  id: string;
  quiz_id: string;
  token_hash: string;
  role: CollaboratorRole;
  label: string;
  created_by: string;
  created_at: number;
  expires_at: number | null;
  max_uses: number | null;
  use_count: number;
  revoked_at: number | null;
}

export type InviteInvalidReason = NonNullable<InvitePreview['reason']>;

/** Tokens are 43 chars; anything wildly different is rejected before hashing. */
const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

/** Why an invite cannot be redeemed right now, or null when it is usable. */
export function inviteInvalidReason(row: InviteRow, now = Date.now()): Exclude<InviteInvalidReason, 'not_found'> | null {
  if (row.revoked_at !== null) return 'revoked';
  if (row.expires_at !== null && row.expires_at <= now) return 'expired';
  if (row.max_uses !== null && row.use_count >= row.max_uses) return 'exhausted';
  return null;
}

export function toInviteInfo(row: InviteRow, now = Date.now()): InviteInfo {
  return {
    id: row.id,
    role: row.role,
    label: row.label,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    maxUses: row.max_uses,
    useCount: row.use_count,
    revokedAt: row.revoked_at,
    active: inviteInvalidReason(row, now) === null,
  };
}

export function listInvites(db: DB, quizId: string): InviteInfo[] {
  const now = Date.now();
  return all<InviteRow>(db, 'SELECT * FROM invites WHERE quiz_id = ? ORDER BY created_at DESC, rowid DESC', quizId).map((r) =>
    toInviteInfo(r, now),
  );
}

export function createInvite(
  db: DB,
  args: { quizId: string; createdBy: string; role: CollaboratorRole; label: string; expiresInHours: number | null; maxUses: number | null },
): { invite: InviteInfo; token: string } {
  const token = randomToken(32);
  // Strictly after the latest removal on this quiz, so an invite issued right after removing
  // someone (even within the same millisecond) counts as "new" for them (see revokedFor()).
  const lastRevocation = one<{ at: number | null }>(db, 'SELECT MAX(revoked_at) AS at FROM quiz_access_revocations WHERE quiz_id = ?', args.quizId)?.at;
  const now = Math.max(Date.now(), (lastRevocation ?? 0) + 1);
  const row: InviteRow = {
    id: newId(),
    quiz_id: args.quizId,
    token_hash: sha256(token),
    role: args.role,
    label: args.label,
    created_by: args.createdBy,
    created_at: now,
    expires_at: args.expiresInHours === null ? null : now + args.expiresInHours * 3600_000,
    max_uses: args.maxUses,
    use_count: 0,
    revoked_at: null,
  };
  run(
    db,
    `INSERT INTO invites (id, quiz_id, token_hash, role, label, created_by, created_at, expires_at, max_uses, use_count, revoked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)`,
    row.id,
    row.quiz_id,
    row.token_hash,
    row.role,
    row.label,
    row.created_by,
    row.created_at,
    row.expires_at,
    row.max_uses,
  );
  return { invite: toInviteInfo(row, now), token };
}

/** Revoke (idempotent). Throws 404 if the invite does not belong to the quiz. */
export function revokeInvite(db: DB, quizId: string, inviteId: string): void {
  const row = one<{ id: string }>(db, 'SELECT id FROM invites WHERE id = ? AND quiz_id = ?', inviteId, quizId);
  if (!row) throw new HttpError(404, 'not_found', 'Invite not found');
  run(db, 'UPDATE invites SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', Date.now(), inviteId);
}

/** Invite for a plaintext token whose quiz still exists (not soft-deleted). */
function findInvite(db: DB, token: string): (InviteRow & { quiz_title: string; owner_id: string; inviter_name: string }) | undefined {
  if (!TOKEN_RE.test(token)) return undefined;
  return one(
    db,
    `SELECT i.*, q.title AS quiz_title, q.owner_id, u.display_name AS inviter_name
       FROM invites i
       JOIN quizzes q ON q.id = i.quiz_id AND q.deleted_at IS NULL
       JOIN users u ON u.id = i.created_by
      WHERE i.token_hash = ?`,
    sha256(token),
  );
}

function memberRole(db: DB, quizId: string, ownerId: string, userId: string): QuizRole | null {
  if (ownerId === userId) return 'owner';
  return one<{ role: CollaboratorRole }>(db, 'SELECT role FROM quiz_collaborators WHERE quiz_id = ? AND user_id = ?', quizId, userId)?.role ?? null;
}

/**
 * True when `userId` was last removed from (or left) the quiz at or after the invite was created:
 * such an invite can no longer grant or raise their access (whether or not they have since
 * rejoined through a newer invite), though it keeps working for everyone else.
 */
function revokedFor(db: DB, invite: InviteRow, userId: string): boolean {
  const row = one<{ revoked_at: number }>(
    db,
    'SELECT revoked_at FROM quiz_access_revocations WHERE quiz_id = ? AND user_id = ?',
    invite.quiz_id,
    userId,
  );
  return row !== undefined && invite.created_at <= row.revoked_at;
}

const ROLE_RANK: Record<QuizRole, number> = { editor: 1, host: 2, owner: 3 };

/** Read-only preview. Invalid tokens only reveal the reason, never the quiz. */
export function previewInvite(db: DB, token: string, userId: string): InvitePreview {
  const invite = findInvite(db, token);
  if (!invite) return { valid: false, reason: 'not_found' };
  const reason = inviteInvalidReason(invite);
  if (reason) return { valid: false, reason };
  const current = memberRole(db, invite.quiz_id, invite.owner_id, userId);
  // Only when redeeming would change nothing (an editor opening a host invite can upgrade).
  const alreadyMember = current !== null && ROLE_RANK[current] >= ROLE_RANK[invite.role];
  // Same rule as redeemInvite: a pre-removal link may neither re-add nor upgrade them.
  if (!alreadyMember && revokedFor(db, invite, userId)) return { valid: false, reason: 'removed' };
  return {
    valid: true,
    quizId: invite.quiz_id,
    quizTitle: invite.quiz_title,
    role: invite.role,
    invitedBy: invite.inviter_name,
    currentRole: current,
    alreadyMember,
  };
}

function inviteInvalid(reason: InviteInvalidReason, message?: string): HttpError {
  const messages: Record<InviteInvalidReason, string> = {
    not_found: 'This invite link is not valid',
    revoked: 'This invite link has been revoked',
    removed: 'You were removed from this quiz, so this older invite link no longer works for you. Ask the owner for a new invite link.',
    expired: 'This invite link has expired',
    exhausted: 'This invite link has already been used the maximum number of times',
  };
  return new HttpError(410, 'invite_invalid', message ?? messages[reason], { reason });
}

export interface RedeemResult {
  quizId: string;
  role: QuizRole;
  /** True when membership was created or upgraded (a use was consumed). */
  changed: boolean;
}

export function redeemInvite(db: DB, token: string, userId: string): RedeemResult {
  return tx(db, () => {
    const now = Date.now();
    const invite = findInvite(db, token);
    if (!invite) throw inviteInvalid('not_found');
    const reason = inviteInvalidReason(invite, now);
    if (reason) throw inviteInvalid(reason);

    const current = memberRole(db, invite.quiz_id, invite.owner_id, userId);
    if (current !== null && ROLE_RANK[current] >= ROLE_RANK[invite.role]) {
      return { quizId: invite.quiz_id, role: current, changed: false };
    }
    // Checked for upgrades too: someone removed and re-invited with a lower role must not climb
    // back up through a link that existed before the removal.
    if (revokedFor(db, invite, userId)) {
      throw inviteInvalid(
        'removed',
        current === null
          ? 'You no longer have access to this quiz. Ask the owner for a new invite link.'
          : 'This invite link was created before you were removed from this quiz, so it cannot change your access. Ask the owner for a new invite link.',
      );
    }

    // Atomic consume: the WHERE clause re-checks validity so concurrent redeems cannot overshoot max_uses.
    const consumed = run(
      db,
      `UPDATE invites SET use_count = use_count + 1
        WHERE id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
          AND (max_uses IS NULL OR use_count < max_uses)`,
      invite.id,
      now,
    );
    if (Number(consumed.changes) !== 1) throw inviteInvalid('exhausted');

    if (current === null) {
      run(
        db,
        `INSERT INTO quiz_collaborators (quiz_id, user_id, role, invite_id, added_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
        invite.quiz_id,
        userId,
        invite.role,
        invite.id,
        invite.created_by,
        now,
      );
      // Any revocation row is kept: links from before the removal must stay dead for them.
    } else {
      run(db, 'UPDATE quiz_collaborators SET role = ?, invite_id = ? WHERE quiz_id = ? AND user_id = ?', invite.role, invite.id, invite.quiz_id, userId);
    }
    return { quizId: invite.quiz_id, role: invite.role, changed: true };
  });
}
