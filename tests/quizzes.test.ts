import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { all, one } from '../server/db/db.ts';
import { LIMITS } from '../shared/constants.ts';
import type { Question, QuizDraft, QuizSnapshot } from '../shared/types.ts';
import { ApiClient, PNG_1x1, startTestServer, type TestServer } from './helpers.ts';

let srv: TestServer;
let alice: ApiClient;

beforeAll(async () => {
  srv = await startTestServer();
  alice = new ApiClient(srv.baseUrl);
  expect((await alice.register('alice@example.test', 'password123', 'Alice')).status).toBe(201);
});

afterAll(async () => {
  await srv.close();
});

// ---------------------------------------------------------------------------
// Local helpers
// ---------------------------------------------------------------------------

async function createQuiz(api: ApiClient, title?: string): Promise<QuizDraft> {
  const res = await api.post('/api/quizzes', title === undefined ? {} : { title });
  expect(res.status).toBe(201);
  return res.body.quiz;
}

async function addQuestion(api: ApiClient, quizId: string, body: Record<string, unknown> = {}): Promise<{ question: Question; structureRevision: number }> {
  const res = await api.post(`/api/quizzes/${quizId}/questions`, body);
  expect(res.status).toBe(201);
  return res.body;
}

/** PUT body from a server question, with content overrides. */
function putBody(q: Question, overrides: Partial<Question> & { baseRevision?: number } = {}) {
  const { id: _id, revision, position: _p, updatedAt: _u, updatedBy: _b, ...content } = q;
  return { ...content, baseRevision: revision, ...overrides };
}

/** Fill a default 'single' question so it is publishable. */
function playable(q: Question, prompt = 'What is 2 + 2?') {
  return putBody(q, {
    prompt,
    options: q.options.map((o, i) => ({ ...o, text: ['3', '4', '5', '22'][i] ?? `Option ${i}`, isCorrect: i === 1 })),
  });
}

async function upload(api: ApiClient, quizId: string, data: Buffer = PNG_1x1, name = 'pic.png') {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(data)], { type: 'image/png' }), name);
  return api.request('POST', `/api/quizzes/${quizId}/media`, undefined, { form });
}

async function getQuiz(api: ApiClient, quizId: string): Promise<QuizDraft> {
  const res = await api.get(`/api/quizzes/${quizId}`);
  expect(res.status).toBe(200);
  return res.body.quiz;
}

function positionsOf(quiz: QuizDraft) {
  return quiz.questions.map((q) => q.position);
}

// ---------------------------------------------------------------------------

describe('quiz CRUD', () => {
  it('requires sign-in', async () => {
    const anon = new ApiClient(srv.baseUrl);
    expect((await anon.get('/api/quizzes')).status).toBe(401);
    expect((await anon.post('/api/quizzes', {})).status).toBe(401);
  });

  it('creates a draft with defaults and no questions', async () => {
    const quiz = await createQuiz(alice);
    expect(quiz).toMatchObject({
      title: 'Untitled quiz',
      description: '',
      status: 'draft',
      publishedVersion: null,
      hasUnpublishedChanges: true,
      role: 'owner',
      ownerName: 'Alice',
      metaRevision: 1,
      structureRevision: 1,
      questions: [],
    });
    const named = await createQuiz(alice, '  Friday   Fun  ');
    expect(named.title).toBe('Friday Fun');
  });

  it('lists owned quizzes, most recently updated first', async () => {
    const a = await createQuiz(alice, 'List A');
    const b = await createQuiz(alice, 'List B');
    await new Promise((r) => setTimeout(r, 5));
    // Touch A so it becomes the most recent.
    const patch = await alice.patch(`/api/quizzes/${a.id}`, { title: 'List A2', description: 'd', baseRevision: a.metaRevision });
    expect(patch.status).toBe(200);
    const res = await alice.get('/api/quizzes');
    expect(res.status).toBe(200);
    const ids = res.body.quizzes.map((q: { id: string }) => q.id);
    expect(ids.indexOf(a.id)).toBeLessThan(ids.indexOf(b.id));
    const summary = res.body.quizzes.find((q: { id: string }) => q.id === a.id);
    expect(summary).toMatchObject({ title: 'List A2', role: 'owner', status: 'draft', questionCount: 0, ownerName: 'Alice' });
  });

  it('patches meta with optimistic concurrency', async () => {
    const quiz = await createQuiz(alice, 'Meta');
    const ok = await alice.patch(`/api/quizzes/${quiz.id}`, { title: 'Meta 2', description: 'About', baseRevision: 1 });
    expect(ok.status).toBe(200);
    expect(ok.body.quiz).toMatchObject({ id: quiz.id, title: 'Meta 2', description: 'About', metaRevision: 2, hasUnpublishedChanges: true });

    const stale = await alice.patch(`/api/quizzes/${quiz.id}`, { title: 'Meta 3', description: '', baseRevision: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.details.current).toMatchObject({ title: 'Meta 2', metaRevision: 2 });

    const tooLong = await alice.patch(`/api/quizzes/${quiz.id}`, { title: 'x'.repeat(LIMITS.quizTitle + 1), description: '', baseRevision: 2 });
    expect(tooLong.status).toBe(400);
  });

  it('soft-deletes', async () => {
    const quiz = await createQuiz(alice, 'Doomed');
    const del = await alice.delete(`/api/quizzes/${quiz.id}`);
    expect(del.status).toBe(204);
    expect((await alice.get(`/api/quizzes/${quiz.id}`)).status).toBe(404);
    const list = await alice.get('/api/quizzes');
    expect(list.body.quizzes.some((q: { id: string }) => q.id === quiz.id)).toBe(false);
    const row = one<{ deleted_at: number | null }>(srv.app.ctx.db, 'SELECT deleted_at FROM quizzes WHERE id = ?', quiz.id);
    expect(row?.deleted_at).toBeTypeOf('number');
  });

  it('returns 404 for unknown quizzes', async () => {
    expect((await alice.get('/api/quizzes/does-not-exist')).status).toBe(404);
  });
});

describe('questions and ordering', () => {
  it('creates questions with type defaults, inserting after an anchor', async () => {
    const quiz = await createQuiz(alice, 'Order');
    const q1 = await addQuestion(alice, quiz.id);
    expect(q1.structureRevision).toBe(2);
    expect(q1.question).toMatchObject({ type: 'single', prompt: '', revision: 1, position: 0, points: 1000, durationSec: 20 });
    expect(q1.question.options).toHaveLength(4);
    expect(q1.question.updatedBy).toMatchObject({ displayName: 'Alice' });

    const q2 = await addQuestion(alice, quiz.id, { type: 'truefalse' });
    expect(q2.question.options.map((o) => o.text)).toEqual(['True', 'False']);
    expect(q2.question.position).toBe(1);

    const q3 = await addQuestion(alice, quiz.id, { type: 'poll', afterQuestionId: q1.question.id });
    expect(q3.question.position).toBe(1);
    expect(q3.question.points).toBe(0);
    expect(q3.structureRevision).toBe(4);

    const draft = await getQuiz(alice, quiz.id);
    expect(draft.questions.map((q) => q.id)).toEqual([q1.question.id, q3.question.id, q2.question.id]);
    expect(positionsOf(draft)).toEqual([0, 1, 2]);
    expect(draft.structureRevision).toBe(4);
  });

  it('PUT replaces content, bumps the revision and normalises per type', async () => {
    const quiz = await createQuiz(alice, 'Put');
    const { question } = await addQuestion(alice, quiz.id);
    const body = putBody(question, {
      prompt: '  Capital of France?  ',
      explanation: 'Paris since forever',
      durationSec: 30,
      options: [
        { id: 'opt-aaaaaaaa', text: 'Paris', imageKey: null, imageAlt: '', isCorrect: true },
        { id: 'opt-bbbbbbbb', text: 'Lyon', imageKey: null, imageAlt: '', isCorrect: true },
        { id: 'opt-cccccccc', text: 'Nice', imageKey: null, imageAlt: '', isCorrect: false },
      ],
    });
    const res = await alice.put(`/api/quizzes/${quiz.id}/questions/${question.id}`, body);
    expect(res.status).toBe(200);
    const q: Question = res.body.question;
    expect(q.revision).toBe(2);
    expect(q.prompt).toBe('Capital of France?');
    expect(q.durationSec).toBe(30);
    expect(q.options.map((o) => o.id)).toEqual(['opt-aaaaaaaa', 'opt-bbbbbbbb', 'opt-cccccccc']);
    // 'single' keeps only the first correct option.
    expect(q.options.map((o) => o.isCorrect)).toEqual([true, false, false]);

    // Switch to poll: no correct answers, 0 points.
    const poll = await alice.put(`/api/quizzes/${quiz.id}/questions/${question.id}`, putBody(q, { type: 'poll', points: 1000 }));
    expect(poll.status).toBe(200);
    expect(poll.body.question.points).toBe(0);
    expect(poll.body.question.options.every((o: { isCorrect: boolean }) => !o.isCorrect)).toBe(true);

    // Stale revision -> 409 with the current question.
    const stale = await alice.put(`/api/quizzes/${quiz.id}/questions/${question.id}`, putBody(q, { prompt: 'stale' }));
    expect(stale.status).toBe(409);
    expect(stale.body.error.details.current.revision).toBe(3);

    // Validation errors -> 400.
    const bad = await alice.put(`/api/quizzes/${quiz.id}/questions/${question.id}`, putBody(poll.body.question, { durationSec: 1 }));
    expect(bad.status).toBe(400);
    const dupIds = await alice.put(
      `/api/quizzes/${quiz.id}/questions/${question.id}`,
      putBody(poll.body.question, { options: [poll.body.question.options[0], poll.body.question.options[0]] }),
    );
    expect(dupIds.status).toBe(400);
    expect((await alice.put(`/api/quizzes/${quiz.id}/questions/nope-nope-nope`, putBody(q))).status).toBe(404);
  });

  it('deletes, duplicates and reorders while keeping positions contiguous', async () => {
    const quiz = await createQuiz(alice, 'Structure');
    const a = (await addQuestion(alice, quiz.id)).question;
    const b = (await addQuestion(alice, quiz.id)).question;
    const c = (await addQuestion(alice, quiz.id)).question;
    const filled = await alice.put(`/api/quizzes/${quiz.id}/questions/${a.id}`, playable(a, 'Original A'));
    expect(filled.status).toBe(200);

    // Duplicate A -> inserted right after A with new question + option ids.
    const dup = await alice.post(`/api/quizzes/${quiz.id}/questions/${a.id}/duplicate`);
    expect(dup.status).toBe(201);
    const copy: Question = dup.body.question;
    expect(copy.id).not.toBe(a.id);
    expect(copy.prompt).toBe('Original A');
    expect(copy.position).toBe(1);
    expect(copy.revision).toBe(1);
    const srcOptionIds = new Set(filled.body.question.options.map((o: { id: string }) => o.id));
    expect(copy.options.some((o) => srcOptionIds.has(o.id))).toBe(false);
    expect(copy.options.map((o) => o.isCorrect)).toEqual([false, true, false, false]);

    let draft = await getQuiz(alice, quiz.id);
    expect(draft.questions.map((q) => q.id)).toEqual([a.id, copy.id, b.id, c.id]);

    // Delete B -> renumbered.
    const del = await alice.delete(`/api/quizzes/${quiz.id}/questions/${b.id}`);
    expect(del.status).toBe(200);
    expect(del.body.structureRevision).toBe(draft.structureRevision + 1);
    draft = await getQuiz(alice, quiz.id);
    expect(draft.questions.map((q) => q.id)).toEqual([a.id, copy.id, c.id]);
    expect(positionsOf(draft)).toEqual([0, 1, 2]);
    expect(all(srv.app.ctx.db, 'SELECT * FROM options WHERE question_id = ?', b.id)).toHaveLength(0);
    expect((await alice.delete(`/api/quizzes/${quiz.id}/questions/${b.id}`)).status).toBe(404);

    // Reorder.
    const order = [c.id, a.id, copy.id];
    const re = await alice.put(`/api/quizzes/${quiz.id}/order`, { questionIds: order });
    expect(re.status).toBe(200);
    expect(re.body).toEqual({ questionIds: order, structureRevision: draft.structureRevision + 1 });
    draft = await getQuiz(alice, quiz.id);
    expect(draft.questions.map((q) => q.id)).toEqual(order);
    expect(positionsOf(draft)).toEqual([0, 1, 2]);

    // Reorder with a different id set -> 409 with current order.
    const mismatch = await alice.put(`/api/quizzes/${quiz.id}/order`, { questionIds: [c.id, a.id] });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error.details).toEqual({ questionIds: order, structureRevision: draft.structureRevision });
    const dupes = await alice.put(`/api/quizzes/${quiz.id}/order`, { questionIds: [c.id, a.id, a.id] });
    expect(dupes.status).toBe(409);
  });

  it('enforces the max question limit (422)', async () => {
    const quiz = await createQuiz(alice, 'Big');
    let last: Question | null = null;
    for (let i = 0; i < LIMITS.maxQuestions; i++) last = (await addQuestion(alice, quiz.id)).question;
    const over = await alice.post(`/api/quizzes/${quiz.id}/questions`, {});
    expect(over.status).toBe(422);
    expect(over.body.error.code).toBe('question_limit');
    const dupOver = await alice.post(`/api/quizzes/${quiz.id}/questions/${last!.id}/duplicate`);
    expect(dupOver.status).toBe(422);
    const draft = await getQuiz(alice, quiz.id);
    expect(draft.questions).toHaveLength(LIMITS.maxQuestions);
    expect(positionsOf(draft)).toEqual([...Array(LIMITS.maxQuestions).keys()]);
  });
});

describe('validate and publish', () => {
  it('returns issues (422) until the quiz is valid, then writes an immutable snapshot', async () => {
    const quiz = await createQuiz(alice, 'Publish me');

    const emptyIssues = await alice.get(`/api/quizzes/${quiz.id}/validate`);
    expect(emptyIssues.status).toBe(200);
    expect(emptyIssues.body.issues).toEqual([{ questionId: null, field: 'questions', message: expect.any(String) }]);

    const { question } = await addQuestion(alice, quiz.id);
    const fail = await alice.post(`/api/quizzes/${quiz.id}/publish`);
    expect(fail.status).toBe(422);
    const issues = fail.body.error.details.issues as { questionId: string | null; field: string }[];
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.every((i) => i.questionId === question.id)).toBe(true);
    expect(issues.map((i) => i.field)).toContain('prompt');
    expect(all(srv.app.ctx.db, 'SELECT * FROM quiz_snapshots WHERE quiz_id = ?', quiz.id)).toHaveLength(0);

    const put = await alice.put(`/api/quizzes/${quiz.id}/questions/${question.id}`, {
      ...playable(question),
      explanation: 'Basic maths',
    });
    expect(put.status).toBe(200);
    const saved: Question = put.body.question;
    expect((await alice.get(`/api/quizzes/${quiz.id}/validate`)).body.issues).toEqual([]);

    const ok = await alice.post(`/api/quizzes/${quiz.id}/publish`);
    expect(ok.status).toBe(200);
    expect(ok.body.version).toBe(1);
    expect(ok.body.publishedAt).toBeTypeOf('number');

    const row = one<{ version: number; content: string; published_by: string }>(
      srv.app.ctx.db,
      'SELECT version, content, published_by FROM quiz_snapshots WHERE quiz_id = ?',
      quiz.id,
    )!;
    expect(row.version).toBe(1);
    const expected: QuizSnapshot = {
      quizId: quiz.id,
      version: 1,
      title: 'Publish me',
      description: '',
      publishedAt: ok.body.publishedAt,
      questions: [
        {
          id: saved.id,
          type: 'single',
          prompt: 'What is 2 + 2?',
          imageKey: null,
          imageAlt: '',
          durationSec: 20,
          points: 1000,
          explanation: 'Basic maths',
          options: saved.options.map((o) => ({ id: o.id, text: o.text, imageKey: null, imageAlt: '', isCorrect: o.isCorrect })),
        },
      ],
    };
    expect(JSON.parse(row.content)).toEqual(expected);

    // Status + has_unpublished_changes toggling.
    let draft = await getQuiz(alice, quiz.id);
    expect(draft).toMatchObject({ status: 'published', publishedVersion: 1, hasUnpublishedChanges: false });

    const edit = await alice.put(`/api/quizzes/${quiz.id}/questions/${saved.id}`, putBody(saved, { prompt: 'Edited after publish' }));
    expect(edit.status).toBe(200);
    draft = await getQuiz(alice, quiz.id);
    expect(draft).toMatchObject({ status: 'published', publishedVersion: 1, hasUnpublishedChanges: true });

    // Snapshot v1 is unchanged by draft edits.
    const v1 = one<{ content: string }>(srv.app.ctx.db, 'SELECT content FROM quiz_snapshots WHERE quiz_id = ? AND version = 1', quiz.id)!;
    expect(JSON.parse(v1.content).questions[0].prompt).toBe('What is 2 + 2?');

    // Republish -> version 2.
    const again = await alice.post(`/api/quizzes/${quiz.id}/publish`);
    expect(again.status).toBe(200);
    expect(again.body.version).toBe(2);
    draft = await getQuiz(alice, quiz.id);
    expect(draft).toMatchObject({ publishedVersion: 2, hasUnpublishedChanges: false });

    // Meta and structure edits also flip the flag.
    await alice.patch(`/api/quizzes/${quiz.id}`, { title: 'Publish me!', description: '', baseRevision: draft.metaRevision });
    expect((await getQuiz(alice, quiz.id)).hasUnpublishedChanges).toBe(true);
    await alice.post(`/api/quizzes/${quiz.id}/publish`);
    expect((await getQuiz(alice, quiz.id)).hasUnpublishedChanges).toBe(false);
    await alice.put(`/api/quizzes/${quiz.id}/order`, { questionIds: [saved.id] });
    expect((await getQuiz(alice, quiz.id)).hasUnpublishedChanges).toBe(true);
  });
});

describe('duplicate quiz', () => {
  it('copies content with new ids, copies media to new keys and never publishes', async () => {
    const quiz = await createQuiz(alice, 'Original');
    await alice.patch(`/api/quizzes/${quiz.id}`, { title: 'Original', description: 'Desc', baseRevision: 1 });
    const up1 = await upload(alice, quiz.id);
    const up2 = await upload(alice, quiz.id);
    expect(up1.status).toBe(201);
    expect(up2.status).toBe(201);

    const { question } = await addQuestion(alice, quiz.id);
    const body = playable(question, 'Which picture?');
    body.imageKey = up1.body.key;
    body.imageAlt = 'Prompt picture';
    body.options[0] = { ...body.options[0], imageKey: up2.body.key, imageAlt: 'Option picture' };
    const put = await alice.put(`/api/quizzes/${quiz.id}/questions/${question.id}`, body);
    expect(put.status).toBe(200);
    await addQuestion(alice, quiz.id, { type: 'truefalse' });
    expect((await alice.post(`/api/quizzes/${quiz.id}/publish`)).status).toBe(422); // tf has no prompt yet

    const res = await alice.post(`/api/quizzes/${quiz.id}/duplicate`);
    expect(res.status).toBe(201);
    const copy: QuizDraft = res.body.quiz;
    expect(copy.id).not.toBe(quiz.id);
    expect(copy).toMatchObject({
      title: 'Copy of Original',
      description: 'Desc',
      status: 'draft',
      publishedVersion: null,
      role: 'owner',
      hasUnpublishedChanges: true,
    });
    expect(copy.questions).toHaveLength(2);
    const [cq, ctf] = copy.questions;
    expect(cq.id).not.toBe(question.id);
    expect(cq.prompt).toBe('Which picture?');
    expect(ctf.type).toBe('truefalse');
    expect(cq.options.map((o) => o.id)).not.toEqual(put.body.question.options.map((o: { id: string }) => o.id));
    expect(cq.options.map((o) => o.isCorrect)).toEqual([false, true, false, false]);

    // Media copied to fresh keys owned by the new quiz.
    expect(cq.imageKey).toBeTruthy();
    expect(cq.imageKey).not.toBe(up1.body.key);
    expect(cq.options[0].imageKey).not.toBe(up2.body.key);
    expect(cq.imageAlt).toBe('Prompt picture');
    const db = srv.app.ctx.db;
    for (const key of [cq.imageKey!, cq.options[0].imageKey!]) {
      const media = one<{ quiz_id: string; width: number; mime: string }>(db, 'SELECT quiz_id, width, mime FROM media WHERE key = ?', key);
      expect(media).toMatchObject({ quiz_id: copy.id, width: 1, mime: 'image/png' });
      expect(srv.app.ctx.storage.resolve(key)).not.toBeNull();
      const served = await fetch(`${srv.baseUrl}/media/${key}`);
      expect(served.status).toBe(200);
      expect(Buffer.from(await served.arrayBuffer()).equals(PNG_1x1)).toBe(true);
    }
    // The copy can reference its own media in later edits; the original's keys are foreign to it.
    const foreign = await alice.put(`/api/quizzes/${copy.id}/questions/${cq.id}`, putBody(cq, { imageKey: up1.body.key }));
    expect(foreign.status).toBe(400);

    // Original untouched.
    const original = await getQuiz(alice, quiz.id);
    expect(original.questions[0].imageKey).toBe(up1.body.key);
    expect(original.title).toBe('Original');

    // Long titles are truncated to the limit.
    const long = await createQuiz(alice, 'L'.repeat(LIMITS.quizTitle));
    const longCopy = await alice.post(`/api/quizzes/${long.id}/duplicate`);
    expect(longCopy.body.quiz.title.length).toBe(LIMITS.quizTitle);
    expect(longCopy.body.quiz.title.startsWith('Copy of L')).toBe(true);
  });
});
