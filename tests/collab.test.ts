import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Socket } from 'socket.io-client';
import type { EditorPresence, ImageDisplay, Question, QuizDraft } from '../shared/types.ts';
import { ApiClient, connectSocket, emitAck, PNG_1x1, sleep, startTestServer, waitFor, type TestServer } from './helpers.ts';

let srv: TestServer;
let alice: ApiClient; // owner
let bob: ApiClient; // editor via invite
let aliceId: string;
let bobId: string;
let quiz: QuizDraft;
const sockets: Socket[] = [];

async function editorSocket(cookie?: string): Promise<Socket> {
  const s = await connectSocket(srv.baseUrl, '/editor', cookie);
  sockets.push(s);
  return s;
}

/** Collect every payload of `event` received by `socket` (for "nothing arrived" assertions). */
function record<T = unknown>(socket: Socket, event: string): T[] {
  const seen: T[] = [];
  socket.on(event, (p: T) => seen.push(p));
  return seen;
}

function putBody(q: Question, overrides: Record<string, unknown> = {}) {
  const { id: _id, revision, position: _p, updatedAt: _u, updatedBy: _b, ...content } = q;
  return { ...content, baseRevision: revision, ...overrides };
}

const names = (p: EditorPresence[]) => p.map((e) => e.displayName).sort();

beforeAll(async () => {
  srv = await startTestServer();
  alice = new ApiClient(srv.baseUrl);
  bob = new ApiClient(srv.baseUrl);
  aliceId = (await alice.register('alice@example.test', 'password123', 'Alice')).body.user.id;
  bobId = (await bob.register('bob@example.test', 'password123', 'Bob')).body.user.id;
  quiz = (await alice.post('/api/quizzes', { title: 'Collab quiz' })).body.quiz;
  const { token } = (await alice.post(`/api/quizzes/${quiz.id}/invites`, { role: 'editor' })).body;
  const redeem = await bob.post(`/api/invites/${token}/redeem`);
  expect(redeem.body).toEqual({ quizId: quiz.id, role: 'editor' });
});

afterAll(async () => {
  for (const s of sockets) s.close();
  await srv.close();
});

describe('optimistic concurrency between two editors', () => {
  it('concurrent PUTs with the same baseRevision: exactly one wins, the other gets 409 with current', async () => {
    const { question } = (await alice.post(`/api/quizzes/${quiz.id}/questions`, {})).body as { question: Question };
    const url = `/api/quizzes/${quiz.id}/questions/${question.id}`;
    const [ra, rb] = await Promise.all([
      alice.put(url, putBody(question, { prompt: 'Alice version' })),
      bob.put(url, putBody(question, { prompt: 'Bob version' })),
    ]);
    const statuses = [ra.status, rb.status].sort();
    expect(statuses).toEqual([200, 409]);
    const winner = ra.status === 200 ? ra : rb;
    const loser = ra.status === 200 ? rb : ra;
    expect(winner.body.question.revision).toBe(2);
    expect(loser.body.error.code).toBe('conflict');
    expect(loser.body.error.details.current).toEqual(winner.body.question);

    // Sequential stale save: Bob saves on top of rev 2, Alice's rev-2-based save then conflicts.
    const current: Question = winner.body.question;
    const bobSave = await bob.put(url, putBody(current, { prompt: 'Bob again' }));
    expect(bobSave.status).toBe(200);
    expect(bobSave.body.question.updatedBy).toEqual({ userId: bobId, displayName: 'Bob' });
    const aliceStale = await alice.put(url, putBody(current, { prompt: 'Alice stale' }));
    expect(aliceStale.status).toBe(409);
    expect(aliceStale.body.error.details.current).toMatchObject({ prompt: 'Bob again', revision: 3 });
    // "Keep mine": re-PUT with the new base revision succeeds.
    const keepMine = await alice.put(url, putBody(aliceStale.body.error.details.current, { prompt: 'Alice stale' }));
    expect(keepMine.status).toBe(200);
    expect(keepMine.body.question.revision).toBe(4);
  });

  it('image framing edits fan out to co-editors and conflict like any other field', async () => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(PNG_1x1)], { type: 'image/png' }), 'pic.png');
    const up = await bob.request('POST', `/api/quizzes/${quiz.id}/media`, undefined, { form });
    expect(up.status).toBe(201);
    const { question } = (await alice.post(`/api/quizzes/${quiz.id}/questions`, {})).body as { question: Question };
    const url = `/api/quizzes/${quiz.id}/questions/${question.id}`;
    const withImage: Question = (await bob.put(url, putBody(question, { imageKey: up.body.key, imageAlt: 'Pic' }))).body.question;

    const sa = await editorSocket(alice.cookie);
    expect((await emitAck(sa, 'editor:join', { quizId: quiz.id })).ok).toBe(true);
    const framing: ImageDisplay = {
      stage: { fit: 'cover', zoom: 2, x: 10, y: 90, size: 'xlarge' },
      phone: { fit: 'cover', zoom: 1, x: 50, y: 20, size: 'large', show: true },
    };
    const seen = waitFor<{ question: Question }>(sa, 'quiz:question_upserted', (p) => p.question.id === question.id && p.question.revision === withImage.revision + 1);
    const bobSave = await bob.put(url, putBody(withImage, { imageDisplay: framing }));
    expect(bobSave.status).toBe(200);
    expect((await seen).question.imageDisplay).toEqual(framing);

    // Alice's edit was based on the revision before Bob's framing change: 409 carries his settings.
    const stale = await alice.put(url, putBody(withImage, { imageDisplay: null, prompt: 'Alice' }));
    expect(stale.status).toBe(409);
    expect(stale.body.error.details.current.imageDisplay).toEqual(framing);
    // "Keep mine" on the new revision replaces them.
    const keepMine = await alice.put(url, putBody(stale.body.error.details.current, { imageDisplay: null, prompt: 'Alice' }));
    expect(keepMine.status).toBe(200);
    expect(keepMine.body.question.imageDisplay).toBeNull();
    sa.close();
  });

  it('meta PATCH conflict returns the current meta', async () => {
    const draft = (await alice.get(`/api/quizzes/${quiz.id}`)).body.quiz as QuizDraft;
    const base = draft.metaRevision;
    const first = await bob.patch(`/api/quizzes/${quiz.id}`, { title: 'Bob title', description: 'b', baseRevision: base });
    expect(first.status).toBe(200);
    const second = await alice.patch(`/api/quizzes/${quiz.id}`, { title: 'Alice title', description: 'a', baseRevision: base });
    expect(second.status).toBe(409);
    expect(second.body.error.details.current).toMatchObject({ id: quiz.id, title: 'Bob title', description: 'b', metaRevision: base + 1 });
  });

  it('reorder with a stale question set returns 409 with the current order', async () => {
    const draft = (await bob.get(`/api/quizzes/${quiz.id}`)).body.quiz as QuizDraft;
    const staleIds = draft.questions.map((q) => q.id);
    const added = await alice.post(`/api/quizzes/${quiz.id}/questions`, {});
    expect(added.status).toBe(201);
    const res = await bob.put(`/api/quizzes/${quiz.id}/order`, { questionIds: [...staleIds].reverse() });
    expect(res.status).toBe(409);
    expect(res.body.error.details).toEqual({
      questionIds: [...staleIds, added.body.question.id],
      structureRevision: added.body.structureRevision,
    });
  });
});

describe('editor namespace', () => {
  it('rejects joins from signed-out sockets and strangers', async () => {
    const anon = await editorSocket();
    expect(await emitAck(anon, 'editor:join', { quizId: quiz.id })).toMatchObject({ ok: false, code: 'unauthorized' });

    const carol = new ApiClient(srv.baseUrl);
    await carol.register('carol@example.test', 'password123', 'Carol');
    const stranger = await editorSocket(carol.cookie);
    expect(await emitAck(stranger, 'editor:join', { quizId: quiz.id })).toMatchObject({ ok: false, code: 'not_found' });
    expect(await emitAck(stranger, 'editor:join', { nope: true })).toMatchObject({ ok: false, code: 'invalid' });
  });

  it('broadcasts presence (deduplicated per user) and focus changes', async () => {
    const sa = await editorSocket(alice.cookie);
    const joinA = await emitAck(sa, 'editor:join', { quizId: quiz.id });
    expect(joinA).toEqual({ ok: true, presence: [{ userId: aliceId, displayName: 'Alice', questionId: null }] });

    const sb = await editorSocket(bob.cookie);
    const aliceSeesBob = waitFor<EditorPresence[]>(sa, 'editor:presence', (p) => p.length === 2);
    const joinB = await emitAck(sb, 'editor:join', { quizId: quiz.id });
    expect(joinB.ok).toBe(true);
    expect(names(joinB.presence)).toEqual(['Alice', 'Bob']);
    expect(names(await aliceSeesBob)).toEqual(['Alice', 'Bob']);

    // A second tab for Bob does not add a second presence entry.
    const sb2 = await editorSocket(bob.cookie);
    const join2 = await emitAck(sb2, 'editor:join', { quizId: quiz.id });
    expect(join2.presence).toHaveLength(2);

    // Focus is visible to others.
    const draft = (await alice.get(`/api/quizzes/${quiz.id}`)).body.quiz as QuizDraft;
    const qid = draft.questions[0].id;
    const focusSeen = waitFor<EditorPresence[]>(sa, 'editor:presence', (p) => p.some((e) => e.userId === bobId && e.questionId === qid));
    expect(await emitAck(sb2, 'editor:focus', { quizId: quiz.id, questionId: qid })).toEqual({ ok: true });
    const afterFocus = await focusSeen;
    expect(afterFocus).toHaveLength(2);

    // Closing one of Bob's tabs keeps Bob present (other tab still open).
    const afterClose = waitFor<EditorPresence[]>(sa, 'editor:presence');
    sb2.close();
    const p = await afterClose;
    expect(names(p)).toEqual(['Alice', 'Bob']);

    // Leaving removes Bob entirely.
    const afterLeave = waitFor<EditorPresence[]>(sa, 'editor:presence', (list) => list.length === 1);
    expect(await emitAck(sb, 'editor:leave', { quizId: quiz.id })).toEqual({ ok: true });
    expect(await afterLeave).toEqual([{ userId: aliceId, displayName: 'Alice', questionId: null }]);
    sa.close();
    sb.close();
  });

  it('fans out every content mutation to the other editor', async () => {
    const sa = await editorSocket(alice.cookie);
    const sb = await editorSocket(bob.cookie);
    expect((await emitAck(sa, 'editor:join', { quizId: quiz.id })).ok).toBe(true);
    expect((await emitAck(sb, 'editor:join', { quizId: quiz.id })).ok).toBe(true);

    // Meta
    const draft = (await alice.get(`/api/quizzes/${quiz.id}`)).body.quiz as QuizDraft;
    const metaEvt = waitFor(sb, 'quiz:meta_updated');
    const meta = await alice.patch(`/api/quizzes/${quiz.id}`, { title: 'Live title', description: '', baseRevision: draft.metaRevision });
    expect(await metaEvt).toEqual(meta.body.quiz);

    // Create question
    const createdEvt = waitFor(sb, 'quiz:question_upserted');
    const created = await alice.post(`/api/quizzes/${quiz.id}/questions`, { type: 'truefalse' });
    expect(await createdEvt).toEqual(created.body);

    // Update question
    const q: Question = created.body.question;
    const updEvt = waitFor<{ question: Question; structureRevision: number }>(sb, 'quiz:question_upserted', (p) => p.question.revision === 2);
    const upd = await alice.put(`/api/quizzes/${quiz.id}/questions/${q.id}`, putBody(q, { prompt: 'The sky is blue' }));
    const updPayload = await updEvt;
    expect(updPayload.question).toEqual(upd.body.question);
    expect(updPayload.structureRevision).toBe(created.body.structureRevision);

    // Bob's edits reach Alice too.
    const bobEvt = waitFor<{ question: Question }>(sa, 'quiz:question_upserted', (p) => p.question.revision === 3);
    await bob.put(`/api/quizzes/${quiz.id}/questions/${q.id}`, putBody(upd.body.question, { prompt: 'Grass is green' }));
    expect((await bobEvt).question.updatedBy?.displayName).toBe('Bob');

    // Duplicate
    const dupEvt = waitFor<{ question: Question }>(sb, 'quiz:question_upserted', (p) => p.question.id !== q.id);
    const dup = await alice.post(`/api/quizzes/${quiz.id}/questions/${q.id}/duplicate`);
    expect(await dupEvt).toEqual(dup.body);

    // Reorder
    const order = ((await alice.get(`/api/quizzes/${quiz.id}`)).body.quiz as QuizDraft).questions.map((x) => x.id).reverse();
    const orderEvt = waitFor(sb, 'quiz:order_updated');
    const re = await alice.put(`/api/quizzes/${quiz.id}/order`, { questionIds: order });
    expect(await orderEvt).toEqual(re.body);

    // Delete
    const delEvt = waitFor(sb, 'quiz:question_deleted');
    const del = await alice.delete(`/api/quizzes/${quiz.id}/questions/${dup.body.question.id}`);
    expect(await delEvt).toEqual({ questionId: dup.body.question.id, structureRevision: del.body.structureRevision });

    // Publish (owner) — make every question publishable first.
    const current = ((await alice.get(`/api/quizzes/${quiz.id}`)).body.quiz as QuizDraft).questions;
    for (const question of current) {
      if (question.type === 'truefalse') continue; // already has prompt + correct answer
      const body = putBody(question, {
        prompt: 'Pick B',
        options: question.options.map((o, i) => ({ ...o, text: `Opt ${i}`, isCorrect: i === 1 })),
      });
      expect((await alice.put(`/api/quizzes/${quiz.id}/questions/${question.id}`, body)).status).toBe(200);
    }
    const pubEvt = waitFor(sb, 'quiz:published');
    const pub = await alice.post(`/api/quizzes/${quiz.id}/publish`);
    expect(pub.status).toBe(200);
    expect(await pubEvt).toEqual(pub.body);

    sa.close();
    sb.close();
  });

  it('removing a collaborator revokes access immediately (event, presence, HTTP 404)', async () => {
    const sa = await editorSocket(alice.cookie);
    const sb = await editorSocket(bob.cookie);
    expect((await emitAck(sa, 'editor:join', { quizId: quiz.id })).ok).toBe(true);
    const joinB = await emitAck(sb, 'editor:join', { quizId: quiz.id });
    expect(joinB.presence).toHaveLength(2);

    const revoked = waitFor(sb, 'editor:access_revoked');
    const presenceAfter = waitFor<EditorPresence[]>(sa, 'editor:presence', (p) => p.length === 1);
    const del = await alice.delete(`/api/quizzes/${quiz.id}/collaborators/${bobId}`);
    expect(del.status).toBe(204);
    expect(await revoked).toEqual({ quizId: quiz.id });
    expect(await presenceAfter).toEqual([{ userId: aliceId, displayName: 'Alice', questionId: null }]);

    // Bob's socket no longer receives quiz broadcasts.
    const leaked = record(sb, 'quiz:meta_updated');
    const metaRev = ((await alice.get(`/api/quizzes/${quiz.id}`)).body.quiz as QuizDraft).metaRevision;
    const aliceGot = waitFor(sa, 'quiz:meta_updated');
    await alice.patch(`/api/quizzes/${quiz.id}`, { title: 'After removal', description: '', baseRevision: metaRev });
    await aliceGot;
    await sleep(100);
    expect(leaked).toEqual([]);

    // HTTP and socket access are gone.
    expect((await bob.get(`/api/quizzes/${quiz.id}`)).status).toBe(404);
    expect((await bob.put(`/api/quizzes/${quiz.id}/order`, { questionIds: [] })).status).toBe(404);
    expect(await emitAck(sb, 'editor:join', { quizId: quiz.id })).toMatchObject({ ok: false, code: 'not_found' });
    expect(await emitAck(sb, 'editor:focus', { quizId: quiz.id, questionId: null })).toMatchObject({ ok: false });

    sa.close();
    sb.close();
  });

  it('deleting the quiz notifies everyone in the room', async () => {
    const q2 = (await alice.post('/api/quizzes', { title: 'To delete' })).body.quiz as QuizDraft;
    const sa = await editorSocket(alice.cookie);
    expect((await emitAck(sa, 'editor:join', { quizId: q2.id })).ok).toBe(true);
    const revoked = waitFor(sa, 'editor:access_revoked');
    expect((await alice.delete(`/api/quizzes/${q2.id}`)).status).toBe(204);
    expect(await revoked).toEqual({ quizId: q2.id });
    sa.close();
  });
});

describe('editor socket rate limit', () => {
  let limited: TestServer;
  beforeAll(async () => {
    limited = await startTestServer({ disableRateLimit: false });
  });
  afterAll(async () => {
    await limited.close();
  });

  it('drops events beyond 30/sec per socket', async () => {
    const owner = new ApiClient(limited.baseUrl);
    await owner.register('o@example.test', 'password123', 'Owner');
    const q = (await owner.post('/api/quizzes', {})).body.quiz as QuizDraft;
    const s = await connectSocket(limited.baseUrl, '/editor', owner.cookie);
    try {
      const acks = await Promise.all(Array.from({ length: 35 }, () => emitAck(s, 'editor:join', { quizId: q.id })));
      const limitedAcks = acks.filter((a) => a.ok === false && a.code === 'rate_limited');
      expect(acks.filter((a) => a.ok === true)).toHaveLength(30);
      expect(limitedAcks).toHaveLength(5);
    } finally {
      s.close();
    }
  });
});
