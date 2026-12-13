import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { one, run } from '../server/db/db.ts';
import { sha256 } from '../server/lib/crypto.ts';
import { HttpError } from '../server/lib/http.ts';
import { can, requireQuizCapability } from '../server/quizzes/permissions.ts';
import type { InviteCreated, QuizDraft } from '../shared/types.ts';
import { ApiClient, startTestServer, type TestServer } from './helpers.ts';

let srv: TestServer;
let alice: ApiClient; // owner
let bob: ApiClient; // becomes editor, later host
let carol: ApiClient;
let dave: ApiClient; // stranger
let ids: Record<'alice' | 'bob' | 'carol' | 'dave', string>;
let quiz: QuizDraft;

beforeAll(async () => {
  srv = await startTestServer();
  alice = new ApiClient(srv.baseUrl);
  bob = new ApiClient(srv.baseUrl);
  carol = new ApiClient(srv.baseUrl);
  dave = new ApiClient(srv.baseUrl);
  ids = {
    alice: (await alice.register('alice@example.test', 'password123', 'Alice')).body.user.id,
    bob: (await bob.register('bob@example.test', 'password123', 'Bob')).body.user.id,
    carol: (await carol.register('carol@example.test', 'password123', 'Carol')).body.user.id,
    dave: (await dave.register('dave@example.test', 'password123', 'Dave')).body.user.id,
  };
  quiz = (await alice.post('/api/quizzes', { title: 'Team Trivia' })).body.quiz;
});

afterAll(async () => {
  await srv.close();
});

async function createInvite(body: Record<string, unknown> = {}, api = alice, quizId = quiz.id) {
  return api.post<InviteCreated>(`/api/quizzes/${quizId}/invites`, body);
}

function useCount(inviteId: string): number {
  return one<{ use_count: number }>(srv.app.ctx.db, 'SELECT use_count FROM invites WHERE id = ?', inviteId)!.use_count;
}

describe('invite creation and storage', () => {
  it('returns the token once and stores only its SHA-256', async () => {
    const before = Date.now();
    const res = await createInvite({ label: 'Marketing team' });
    expect(res.status).toBe(201);
    const { invite, token, url } = res.body;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url).toBe(`${srv.baseUrl}/invite/${token}`);
    expect(invite).toMatchObject({ role: 'editor', label: 'Marketing team', maxUses: null, useCount: 0, revokedAt: null, active: true });
    expect(invite.expiresAt! - before).toBeGreaterThanOrEqual(72 * 3600_000 - 1000);
    expect(invite.expiresAt! - before).toBeLessThanOrEqual(72 * 3600_000 + 5000);
    expect(res.headers.get('cache-control')).toBe('no-store');

    const row = one<Record<string, unknown>>(srv.app.ctx.db, 'SELECT * FROM invites WHERE id = ?', invite.id)!;
    expect(row.token_hash).toBe(sha256(token));
    expect(JSON.stringify(row)).not.toContain(token);
    // Nothing else in the database holds the plaintext token either.
    const anyRow = one(srv.app.ctx.db, "SELECT 1 AS hit FROM invites WHERE token_hash = ? OR label = ? OR id = ?", token, token, token);
    expect(anyRow).toBeUndefined();

    const list = await alice.get(`/api/quizzes/${quiz.id}/invites`);
    expect(list.status).toBe(200);
    expect(list.body.invites[0].id).toBe(invite.id);
    expect(list.text).not.toContain(token);
    expect(list.text).not.toContain(sha256(token));
  });

  it('lists invites newest first and validates input', async () => {
    const a = (await createInvite({ label: 'first', expiresInHours: null })).body.invite;
    const b = (await createInvite({ label: 'second', role: 'host', maxUses: 3 })).body.invite;
    expect(a.expiresAt).toBeNull();
    expect(b).toMatchObject({ role: 'host', maxUses: 3 });
    const list = (await alice.get(`/api/quizzes/${quiz.id}/invites`)).body.invites as { id: string }[];
    expect(list.findIndex((i) => i.id === b.id)).toBeLessThan(list.findIndex((i) => i.id === a.id));

    expect((await createInvite({ role: 'owner' })).status).toBe(400);
    expect((await createInvite({ maxUses: 0 })).status).toBe(400);
    expect((await createInvite({ expiresInHours: 24 * 365 })).status).toBe(400);
  });
});

describe('preview and redeem', () => {
  let editorInvite: InviteCreated;

  beforeAll(async () => {
    editorInvite = (await createInvite({ label: 'for bob' })).body;
  });

  it('requires sign-in', async () => {
    const anon = new ApiClient(srv.baseUrl);
    expect((await anon.get(`/api/invites/${editorInvite.token}`)).status).toBe(401);
    expect((await anon.post(`/api/invites/${editorInvite.token}/redeem`)).status).toBe(401);
  });

  it('previews without consuming', async () => {
    const res = await bob.get(`/api/invites/${editorInvite.token}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      valid: true,
      quizId: quiz.id,
      quizTitle: 'Team Trivia',
      role: 'editor',
      invitedBy: 'Alice',
      currentRole: null,
      alreadyMember: false,
    });
    await bob.get(`/api/invites/${editorInvite.token}`);
    expect(useCount(editorInvite.invite.id)).toBe(0);
    expect((await bob.get(`/api/quizzes/${quiz.id}`)).status).toBe(404);

    const bogus = await bob.get('/api/invites/not-a-real-token-at-all-xxxxxxxxxxxxxxxxxxx');
    expect(bogus.status).toBe(200);
    expect(bogus.body).toEqual({ valid: false, reason: 'not_found' });
  });

  it('redeems: adds the collaborator and increments use_count', async () => {
    const res = await bob.post(`/api/invites/${editorInvite.token}/redeem`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ quizId: quiz.id, role: 'editor' });
    expect(useCount(editorInvite.invite.id)).toBe(1);

    const draft = await bob.get(`/api/quizzes/${quiz.id}`);
    expect(draft.status).toBe(200);
    expect(draft.body.quiz.role).toBe('editor');
    expect((await bob.get(`/api/invites/${editorInvite.token}`)).body.alreadyMember).toBe(true);

    // Re-redeeming as an existing member is a no-op that does not burn a use.
    const again = await bob.post(`/api/invites/${editorInvite.token}/redeem`);
    expect(again.status).toBe(200);
    expect(useCount(editorInvite.invite.id)).toBe(1);

    const list = await bob.get('/api/quizzes');
    expect(list.body.quizzes.find((q: { id: string }) => q.id === quiz.id)).toMatchObject({ role: 'editor', ownerName: 'Alice' });
  });

  it('owner redeeming is a no-op success', async () => {
    const res = await alice.post(`/api/invites/${editorInvite.token}/redeem`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ quizId: quiz.id, role: 'owner' });
    expect(useCount(editorInvite.invite.id)).toBe(1);
    const collab = one(srv.app.ctx.db, 'SELECT 1 AS x FROM quiz_collaborators WHERE quiz_id = ? AND user_id = ?', quiz.id, ids.alice);
    expect(collab).toBeUndefined();
  });

  it('rejects revoked invites with 410', async () => {
    const { invite, token } = (await createInvite()).body;
    expect((await alice.delete(`/api/quizzes/${quiz.id}/invites/${invite.id}`)).status).toBe(204);
    expect((await alice.delete(`/api/quizzes/${quiz.id}/invites/${invite.id}`)).status).toBe(204); // idempotent

    expect((await carol.get(`/api/invites/${token}`)).body).toEqual({ valid: false, reason: 'revoked' });
    const res = await carol.post(`/api/invites/${token}/redeem`);
    expect(res.status).toBe(410);
    expect(res.body.error).toMatchObject({ code: 'invite_invalid', details: { reason: 'revoked' } });
    expect(useCount(invite.id)).toBe(0);

    const listed = (await alice.get(`/api/quizzes/${quiz.id}/invites`)).body.invites.find((i: { id: string }) => i.id === invite.id);
    expect(listed.active).toBe(false);
    expect(listed.revokedAt).toBeTypeOf('number');
  });

  it('rejects expired invites with 410', async () => {
    const { invite, token } = (await createInvite({ expiresInHours: 1 })).body;
    run(srv.app.ctx.db, 'UPDATE invites SET expires_at = ? WHERE id = ?', Date.now() - 1000, invite.id);
    expect((await carol.get(`/api/invites/${token}`)).body).toEqual({ valid: false, reason: 'expired' });
    const res = await carol.post(`/api/invites/${token}/redeem`);
    expect(res.status).toBe(410);
    expect(res.body.error).toMatchObject({ code: 'invite_invalid', details: { reason: 'expired' } });
  });

  it('rejects exhausted invites with 410', async () => {
    const { invite, token } = (await createInvite({ maxUses: 1 })).body;
    expect((await carol.post(`/api/invites/${token}/redeem`)).status).toBe(200);
    expect(useCount(invite.id)).toBe(1);
    expect((await dave.get(`/api/invites/${token}`)).body).toEqual({ valid: false, reason: 'exhausted' });
    const res = await dave.post(`/api/invites/${token}/redeem`);
    expect(res.status).toBe(410);
    expect(res.body.error).toMatchObject({ code: 'invite_invalid', details: { reason: 'exhausted' } });
    expect(useCount(invite.id)).toBe(1);
    expect((await dave.get(`/api/quizzes/${quiz.id}`)).status).toBe(404);
  });

  it('unknown tokens are 410 on redeem', async () => {
    const res = await dave.post('/api/invites/zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz/redeem');
    expect(res.status).toBe(410);
    expect(res.body.error.details.reason).toBe('not_found');
  });

  it('upgrades editor -> host but never downgrades', async () => {
    const host = (await createInvite({ role: 'host' })).body;
    // The preview offers the upgrade: an editor opening a host invite is not "already a member".
    expect((await bob.get(`/api/invites/${host.token}`)).body).toMatchObject({ valid: true, role: 'host', currentRole: 'editor', alreadyMember: false });
    const up = await bob.post(`/api/invites/${host.token}/redeem`);
    expect(up.status).toBe(200);
    expect(up.body).toEqual({ quizId: quiz.id, role: 'host' });
    expect(useCount(host.invite.id)).toBe(1);
    expect((await bob.get(`/api/quizzes/${quiz.id}`)).body.quiz.role).toBe('host');

    const editor = (await createInvite({ role: 'editor' })).body;
    // A host opening an editor invite (or the owner opening any invite) has nothing to accept.
    expect((await bob.get(`/api/invites/${editor.token}`)).body).toMatchObject({ valid: true, currentRole: 'host', alreadyMember: true });
    expect((await alice.get(`/api/invites/${host.token}`)).body).toMatchObject({ valid: true, currentRole: 'owner', alreadyMember: true });
    const down = await bob.post(`/api/invites/${editor.token}/redeem`);
    expect(down.status).toBe(200);
    expect(down.body.role).toBe('host');
    expect(useCount(editor.invite.id)).toBe(0);
    expect((await bob.get(`/api/quizzes/${quiz.id}`)).body.quiz.role).toBe('host');

    // Host can publish (gets a validation 422 rather than a 403) but still cannot manage access.
    expect((await bob.post(`/api/quizzes/${quiz.id}/publish`)).status).toBe(422);
    expect((await bob.post(`/api/quizzes/${quiz.id}/sessions`, {})).status).toBe(422); // may launch; never published
    expect((await createInvite({}, bob)).status).toBe(403);
  });

  it('does not reveal anything for invites of a deleted quiz', async () => {
    const other = (await alice.post('/api/quizzes', { title: 'Short lived' })).body.quiz as QuizDraft;
    const { token } = (await createInvite({}, alice, other.id)).body;
    expect((await alice.delete(`/api/quizzes/${other.id}`)).status).toBe(204);
    expect((await dave.get(`/api/invites/${token}`)).body).toEqual({ valid: false, reason: 'not_found' });
    expect((await dave.post(`/api/invites/${token}/redeem`)).status).toBe(410);
  });
});

describe('role permissions', () => {
  let edQuiz: QuizDraft;
  let edToken: string;

  beforeAll(async () => {
    // Fresh quiz where Carol is a plain editor.
    edQuiz = (await alice.post('/api/quizzes', { title: 'Editor perms' })).body.quiz;
    edToken = (await createInvite({ role: 'editor' }, alice, edQuiz.id)).body.token;
    expect((await carol.post(`/api/invites/${edToken}/redeem`)).status).toBe(200);
  });

  it('editor can view, edit and duplicate', async () => {
    expect((await carol.get(`/api/quizzes/${edQuiz.id}`)).status).toBe(200);
    expect((await carol.post(`/api/quizzes/${edQuiz.id}/questions`, {})).status).toBe(201);
    expect((await carol.patch(`/api/quizzes/${edQuiz.id}`, { title: 'Renamed', description: '', baseRevision: 1 })).status).toBe(200);
    const dup = await carol.post(`/api/quizzes/${edQuiz.id}/duplicate`);
    expect(dup.status).toBe(201);
    expect(dup.body.quiz.role).toBe('owner');
    expect(dup.body.quiz.ownerName).toBe('Carol');
  });

  it('editor cannot create/list/revoke invites (403)', async () => {
    expect((await createInvite({}, carol, edQuiz.id)).status).toBe(403);
    expect((await carol.get(`/api/quizzes/${edQuiz.id}/invites`)).status).toBe(403);
    const inv = (await createInvite({}, alice, edQuiz.id)).body.invite;
    expect((await carol.delete(`/api/quizzes/${edQuiz.id}/invites/${inv.id}`)).status).toBe(403);
  });

  it('editor cannot publish, launch, delete or remove others (403)', async () => {
    const publish = await carol.post(`/api/quizzes/${edQuiz.id}/publish`);
    expect(publish.status).toBe(403);
    expect(publish.body.error.code).toBe('forbidden');
    expect((await carol.delete(`/api/quizzes/${edQuiz.id}`)).status).toBe(403);
    expect((await carol.delete(`/api/quizzes/${edQuiz.id}/collaborators/${ids.alice}`)).status).toBe(403);

    // Launch (sessions router) authorizes through the same capability check.
    const launch = await carol.post(`/api/quizzes/${edQuiz.id}/sessions`, {});
    expect(launch.status).toBe(403);
    expect(can('editor', 'launch')).toBe(false);
    let thrown: unknown;
    try {
      requireQuizCapability(srv.app.ctx.db, ids.carol, edQuiz.id, 'launch');
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(HttpError);
    expect((thrown as HttpError).status).toBe(403);

    expect((await alice.get(`/api/quizzes/${edQuiz.id}`)).status).toBe(200); // quiz still there
  });

  it('stranger gets 404 everywhere on the quiz', async () => {
    const base = `/api/quizzes/${edQuiz.id}`;
    expect((await dave.get(base)).status).toBe(404);
    expect((await dave.patch(base, { title: 'x', description: '', baseRevision: 1 })).status).toBe(404);
    expect((await dave.delete(base)).status).toBe(404);
    expect((await dave.post(`${base}/publish`)).status).toBe(404);
    expect((await dave.post(`${base}/duplicate`)).status).toBe(404);
    expect((await dave.post(`${base}/questions`, {})).status).toBe(404);
    expect((await dave.get(`${base}/collaborators`)).status).toBe(404);
    expect((await dave.get(`${base}/invites`)).status).toBe(404);
    expect((await dave.post(`${base}/invites`, {})).status).toBe(404);
    expect((await dave.get(`${base}/validate`)).status).toBe(404);
    expect((await dave.post(`${base}/sessions`, {})).status).toBe(404);
    let thrown: unknown;
    try {
      requireQuizCapability(srv.app.ctx.db, ids.dave, edQuiz.id, 'launch');
    } catch (err) {
      thrown = err;
    }
    expect((thrown as HttpError).status).toBe(404);
  });

  it('lists collaborators owner first, emails only for the owner', async () => {
    const asOwner = await alice.get(`/api/quizzes/${edQuiz.id}/collaborators`);
    expect(asOwner.status).toBe(200);
    expect(asOwner.body.collaborators).toEqual([
      { userId: ids.alice, displayName: 'Alice', email: 'alice@example.test', role: 'owner', addedAt: expect.any(Number) },
      { userId: ids.carol, displayName: 'Carol', email: 'carol@example.test', role: 'editor', addedAt: expect.any(Number) },
    ]);
    const asEditor = await carol.get(`/api/quizzes/${edQuiz.id}/collaborators`);
    expect(asEditor.body.collaborators.map((c: { userId: string }) => c.userId)).toEqual([ids.alice, ids.carol]);
    expect(asEditor.text).not.toContain('@example.test');
  });

  it('owner cannot be removed; collaborators can leave; removed users get 404', async () => {
    expect((await alice.delete(`/api/quizzes/${edQuiz.id}/collaborators/${ids.alice}`)).status).toBe(400);
    expect((await alice.delete(`/api/quizzes/${edQuiz.id}/collaborators/${ids.dave}`)).status).toBe(404);

    const leave = await carol.delete(`/api/quizzes/${edQuiz.id}/collaborators/${ids.carol}`);
    expect(leave.status).toBe(204);
    expect((await carol.get(`/api/quizzes/${edQuiz.id}`)).status).toBe(404);

    // Re-invite then owner removes her.
    const token = (await createInvite({}, alice, edQuiz.id)).body.token;
    expect((await carol.post(`/api/invites/${token}/redeem`)).status).toBe(200);
    expect((await carol.get(`/api/quizzes/${edQuiz.id}`)).status).toBe(200);
    expect((await alice.delete(`/api/quizzes/${edQuiz.id}/collaborators/${ids.carol}`)).status).toBe(204);
    expect((await carol.get(`/api/quizzes/${edQuiz.id}`)).status).toBe(404);
    expect((await carol.get('/api/quizzes')).body.quizzes.some((q: { id: string }) => q.id === edQuiz.id)).toBe(false);
  });

  it('revoking an invite of another quiz is 404', async () => {
    const inv = (await createInvite({}, alice, quiz.id)).body.invite;
    expect((await alice.delete(`/api/quizzes/${edQuiz.id}/invites/${inv.id}`)).status).toBe(404);
  });
});

describe('removed collaborators and old invite links', () => {
  let rq: QuizDraft;
  let shared: InviteCreated; // one team-wide editor link (unlimited uses)

  beforeAll(async () => {
    rq = (await alice.post('/api/quizzes', { title: 'Removal rules' })).body.quiz;
    shared = (await createInvite({ label: 'team link' }, alice, rq.id)).body;
  });

  function revocation(userId: string) {
    return one(srv.app.ctx.db, 'SELECT revoked_by FROM quiz_access_revocations WHERE quiz_id = ? AND user_id = ?', rq.id, userId);
  }

  it('a removed collaborator cannot rejoin with the same link (410, preview says removed, no use consumed)', async () => {
    expect((await bob.post(`/api/invites/${shared.token}/redeem`)).status).toBe(200);
    expect((await alice.delete(`/api/quizzes/${rq.id}/collaborators/${ids.bob}`)).status).toBe(204);
    expect(revocation(ids.bob)).toEqual({ revoked_by: ids.alice });
    const uses = useCount(shared.invite.id);

    expect((await bob.get(`/api/invites/${shared.token}`)).body).toEqual({ valid: false, reason: 'removed' });
    const again = await bob.post(`/api/invites/${shared.token}/redeem`);
    expect(again.status).toBe(410);
    expect(again.body.error).toMatchObject({ code: 'invite_invalid', details: { reason: 'removed' } });
    expect(again.body.error.message).toMatch(/new invite/);
    expect(useCount(shared.invite.id)).toBe(uses);
    expect((await bob.get(`/api/quizzes/${rq.id}`)).status).toBe(404);
  });

  it('the same link keeps working for everyone else', async () => {
    expect((await dave.get(`/api/invites/${shared.token}`)).body).toMatchObject({ valid: true, currentRole: null, alreadyMember: false });
    expect((await dave.post(`/api/invites/${shared.token}/redeem`)).status).toBe(200);
    expect((await dave.get(`/api/quizzes/${rq.id}`)).status).toBe(200);
  });

  it('leaving also retires the links that existed', async () => {
    expect((await dave.delete(`/api/quizzes/${rq.id}/collaborators/${ids.dave}`)).status).toBe(204);
    expect(revocation(ids.dave)).toEqual({ revoked_by: ids.dave });
    expect((await dave.post(`/api/invites/${shared.token}/redeem`)).status).toBe(410);
    expect((await dave.get(`/api/quizzes/${rq.id}`)).status).toBe(404);
  });

  it('a removed host loses publish / launch rights for good, even via an old host link', async () => {
    const hostLink = (await createInvite({ role: 'host' }, alice, rq.id)).body;
    expect((await carol.post(`/api/invites/${hostLink.token}/redeem`)).body).toEqual({ quizId: rq.id, role: 'host' });
    expect((await alice.delete(`/api/quizzes/${rq.id}/collaborators/${ids.carol}`)).status).toBe(204);
    expect((await carol.post(`/api/invites/${hostLink.token}/redeem`)).status).toBe(410);
    expect((await carol.post(`/api/invites/${shared.token}/redeem`)).status).toBe(410);
    expect((await carol.post(`/api/quizzes/${rq.id}/publish`)).status).toBe(404);
    expect((await carol.post(`/api/quizzes/${rq.id}/sessions`, {})).status).toBe(404);
  });

  it('an invite created after the removal lets them back in (the revocation is kept)', async () => {
    const fresh = (await createInvite({}, alice, rq.id)).body;
    expect((await bob.get(`/api/invites/${fresh.token}`)).body).toMatchObject({ valid: true, alreadyMember: false });
    expect((await bob.post(`/api/invites/${fresh.token}/redeem`)).body).toEqual({ quizId: rq.id, role: 'editor' });
    expect((await bob.get(`/api/quizzes/${rq.id}`)).status).toBe(200);
    // Kept, so links from before the removal stay dead for him even now that he is back.
    expect(revocation(ids.bob)).toEqual({ revoked_by: ids.alice });

    // Removed again: both the old and the newer link are now dead for him.
    expect((await alice.delete(`/api/quizzes/${rq.id}/collaborators/${ids.bob}`)).status).toBe(204);
    expect((await bob.post(`/api/invites/${fresh.token}/redeem`)).status).toBe(410);
    expect((await bob.post(`/api/invites/${shared.token}/redeem`)).status).toBe(410);
  });

  it('re-invited with a lower role, a removed host cannot climb back up through the old host link', async () => {
    const dq = (await alice.post('/api/quizzes', { title: 'Demotion' })).body.quiz as QuizDraft;
    const oldHost = (await createInvite({ role: 'host' }, alice, dq.id)).body;
    const oldEditor = (await createInvite({ role: 'editor' }, alice, dq.id)).body;
    expect((await bob.post(`/api/invites/${oldHost.token}/redeem`)).body).toEqual({ quizId: dq.id, role: 'host' });

    // Remove + re-invite as editor is how an owner demotes someone.
    expect((await alice.delete(`/api/quizzes/${dq.id}/collaborators/${ids.bob}`)).status).toBe(204);
    const editorLink = (await createInvite({ role: 'editor' }, alice, dq.id)).body;
    expect((await bob.post(`/api/invites/${editorLink.token}/redeem`)).body).toEqual({ quizId: dq.id, role: 'editor' });

    // The pre-removal host link must not upgrade him: preview says removed, redeem is 410, no use consumed.
    const hostUses = useCount(oldHost.invite.id);
    expect((await bob.get(`/api/invites/${oldHost.token}`)).body).toEqual({ valid: false, reason: 'removed' });
    const climb = await bob.post(`/api/invites/${oldHost.token}/redeem`);
    expect(climb.status).toBe(410);
    expect(climb.body.error).toMatchObject({ code: 'invite_invalid', details: { reason: 'removed' } });
    expect(climb.body.error.message).toMatch(/new invite/);
    expect(useCount(oldHost.invite.id)).toBe(hostUses);
    expect(one(srv.app.ctx.db, 'SELECT role FROM quiz_collaborators WHERE quiz_id = ? AND user_id = ?', dq.id, ids.bob)).toEqual({
      role: 'editor',
    });
    expect((await bob.post(`/api/quizzes/${dq.id}/publish`)).status).toBe(403);
    expect((await bob.post(`/api/quizzes/${dq.id}/sessions`, {})).status).toBe(403);

    // An old link that would change nothing stays a harmless no-op (and burns no use).
    const editorUses = useCount(oldEditor.invite.id);
    expect((await bob.get(`/api/invites/${oldEditor.token}`)).body).toMatchObject({ valid: true, currentRole: 'editor', alreadyMember: true });
    expect((await bob.post(`/api/invites/${oldEditor.token}/redeem`)).body).toEqual({ quizId: dq.id, role: 'editor' });
    expect(useCount(oldEditor.invite.id)).toBe(editorUses);

    // The old host link still works for someone who was never removed.
    expect((await carol.post(`/api/invites/${oldHost.token}/redeem`)).body).toEqual({ quizId: dq.id, role: 'host' });

    // A host link issued after the removal is the owner's deliberate choice and does upgrade him.
    const newHost = (await createInvite({ role: 'host' }, alice, dq.id)).body;
    expect((await bob.get(`/api/invites/${newHost.token}`)).body).toMatchObject({ valid: true, currentRole: 'editor', alreadyMember: false });
    expect((await bob.post(`/api/invites/${newHost.token}/redeem`)).body).toEqual({ quizId: dq.id, role: 'host' });
  });
});

describe('invite rate limits', () => {
  let limited: TestServer;
  beforeAll(async () => {
    limited = await startTestServer({ disableRateLimit: false });
  });
  afterAll(async () => {
    await limited.close();
  });

  it('limits invite creation to 30/hour per user', async () => {
    const owner = new ApiClient(limited.baseUrl);
    await owner.register('owner@example.test', 'password123', 'Owner');
    const q = (await owner.post('/api/quizzes', {})).body.quiz;
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) statuses.push((await owner.post(`/api/quizzes/${q.id}/invites`, {})).status);
    expect(statuses.slice(0, 30).every((s) => s === 201)).toBe(true);
    expect(statuses[30]).toBe(429);
  });
});
