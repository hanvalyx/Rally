import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { all, one, run } from '../server/db/db.ts';
import { parseImageDisplay } from '../server/quizzes/repo.ts';
import { LIMITS } from '../shared/constants.ts';
import { DEFAULT_IMAGE_DISPLAY } from '../shared/imageDisplay.ts';
import type { DisplayView, ImageDisplay, Question, QuizDraft, QuizSnapshot, SessionCreated, SessionStateMessage } from '../shared/types.ts';
import { ApiClient, connectSocket, emitAck, PNG_1x1, startTestServer, waitFor, type TestServer } from './helpers.ts';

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
          imageDisplay: null,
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

describe('image display settings (per-question framing)', () => {
  const FRAMED: ImageDisplay = {
    stage: { fit: 'cover', zoom: 1.5, x: 30, y: 70, size: 'large' },
    phone: { fit: 'contain', zoom: 1, x: 50, y: 50, size: 'medium', show: false },
  };

  /** A publishable single-choice question with an uploaded image. */
  async function imageQuestion(quizTitle = 'Framing') {
    const quiz = await createQuiz(alice, quizTitle);
    const up = await upload(alice, quiz.id);
    expect(up.status).toBe(201);
    const { question } = await addQuestion(alice, quiz.id);
    const res = await alice.put(`/api/quizzes/${quiz.id}/questions/${question.id}`, { ...playable(question, 'Which picture?'), imageKey: up.body.key, imageAlt: 'A picture' });
    expect(res.status).toBe(200);
    return { quiz, question: res.body.question as Question };
  }

  const column = (questionId: string) =>
    one<{ image_display: string | null }>(srv.app.ctx.db, 'SELECT image_display FROM questions WHERE id = ?', questionId)!.image_display;

  it('new and existing questions have no settings (the original look)', async () => {
    const { quiz, question } = await imageQuestion();
    expect(question.imageDisplay).toBeNull();
    expect((await getQuiz(alice, quiz.id)).questions[0].imageDisplay).toBeNull();
    expect(column(question.id)).toBeNull();
    const plain = await addQuestion(alice, quiz.id);
    expect(plain.question.imageDisplay).toBeNull();
  });

  it('saves settings with the question, bumps the revision and returns them from GET', async () => {
    const { quiz, question } = await imageQuestion();
    const res = await alice.put(`/api/quizzes/${quiz.id}/questions/${question.id}`, putBody(question, { imageDisplay: FRAMED }));
    expect(res.status).toBe(200);
    const saved: Question = res.body.question;
    expect(saved.revision).toBe(question.revision + 1);
    expect(saved.imageDisplay).toEqual(FRAMED);
    expect(JSON.parse(column(question.id)!)).toEqual(FRAMED);
    const draft = await getQuiz(alice, quiz.id);
    expect(draft.questions[0].imageDisplay).toEqual(FRAMED);
    expect(draft.hasUnpublishedChanges).toBe(true);
  });

  it('keeps the stored settings when a PUT omits imageDisplay (older clients), and resets on null', async () => {
    const { quiz, question } = await imageQuestion();
    const url = `/api/quizzes/${quiz.id}/questions/${question.id}`;
    const framed: Question = (await alice.put(url, putBody(question, { imageDisplay: FRAMED }))).body.question;

    // An older client: its body has no imageDisplay at all.
    const { imageDisplay: _omit, ...legacyBody } = putBody(framed, { prompt: 'Edited by an older tab' });
    expect('imageDisplay' in legacyBody).toBe(false);
    const kept = await alice.put(url, legacyBody);
    expect(kept.status).toBe(200);
    expect(kept.body.question.prompt).toBe('Edited by an older tab');
    expect(kept.body.question.imageDisplay).toEqual(FRAMED);

    const reset = await alice.put(url, putBody(kept.body.question, { imageDisplay: null }));
    expect(reset.status).toBe(200);
    expect(reset.body.question.imageDisplay).toBeNull();
    expect(column(question.id)).toBeNull();
  });

  it('stores settings equal to the original look as null, and rejects out-of-range values (400)', async () => {
    const { quiz, question } = await imageQuestion();
    const url = `/api/quizzes/${quiz.id}/questions/${question.id}`;
    const same = await alice.put(url, putBody(question, { imageDisplay: DEFAULT_IMAGE_DISPLAY }));
    expect(same.status).toBe(200);
    expect(same.body.question.imageDisplay).toBeNull();
    expect(column(question.id)).toBeNull();

    const current: Question = same.body.question;
    expect((await alice.put(url, putBody(current, { imageDisplay: { ...FRAMED, stage: { ...FRAMED.stage, zoom: 5 } } }))).status).toBe(400);
    expect((await alice.put(url, putBody(current, { imageDisplay: { stage: FRAMED.stage } as unknown as ImageDisplay }))).status).toBe(400);
    const phoneXL = { ...FRAMED, phone: { ...FRAMED.phone, size: 'xlarge' } } as unknown as ImageDisplay;
    expect((await alice.put(url, putBody(current, { imageDisplay: phoneXL }))).status).toBe(400);
    expect((await getQuiz(alice, quiz.id)).questions[0].revision).toBe(current.revision);
  });

  it('resets the settings when the image is replaced (by an older client) or removed', async () => {
    const { quiz, question } = await imageQuestion();
    const url = `/api/quizzes/${quiz.id}/questions/${question.id}`;
    let q: Question = (await alice.put(url, putBody(question, { imageDisplay: FRAMED }))).body.question;
    const other = (await upload(alice, quiz.id)).body.key as string;

    // Replaced by an older client (no imageDisplay in the body): framing made for the old picture is dropped.
    const { imageDisplay: _omit, ...legacyReplace } = putBody(q, { imageKey: other });
    q = (await alice.put(url, legacyReplace)).body.question;
    expect(q.imageKey).toBe(other);
    expect(q.imageDisplay).toBeNull();

    // Replaced together with new settings: the new settings win.
    const third = (await upload(alice, quiz.id)).body.key as string;
    q = (await alice.put(url, putBody(q, { imageKey: third, imageDisplay: FRAMED }))).body.question;
    expect(q.imageDisplay).toEqual(FRAMED);

    // Removed: no picture, no settings (even if the body still carries some).
    q = (await alice.put(url, putBody(q, { imageKey: null, imageAlt: '', imageDisplay: FRAMED }))).body.question;
    expect(q.imageKey).toBeNull();
    expect(q.imageDisplay).toBeNull();
    expect(column(question.id)).toBeNull();
  });

  it('copies the settings into published snapshots (null without settings) and into duplicated questions and quizzes', async () => {
    const { quiz, question } = await imageQuestion('Framing publish');
    const url = `/api/quizzes/${quiz.id}/questions/${question.id}`;
    const framed: Question = (await alice.put(url, putBody(question, { imageDisplay: FRAMED }))).body.question;
    const plainAdded = (await addQuestion(alice, quiz.id)).question;
    expect((await alice.put(`/api/quizzes/${quiz.id}/questions/${plainAdded.id}`, playable(plainAdded, 'No picture here'))).status).toBe(200);

    expect((await alice.post(`/api/quizzes/${quiz.id}/publish`)).status).toBe(200);
    const snapshotNow = () =>
      JSON.parse(one<{ content: string }>(srv.app.ctx.db, 'SELECT content FROM quiz_snapshots WHERE quiz_id = ? AND version = 1', quiz.id)!.content) as QuizSnapshot;
    expect(snapshotNow().questions[0].imageDisplay).toEqual(FRAMED);
    expect(snapshotNow().questions[1].imageDisplay).toBeNull();

    // Draft edits never touch the snapshot.
    const cleared: Question = (await alice.put(url, putBody(framed, { imageDisplay: null }))).body.question;
    expect(snapshotNow().questions[0].imageDisplay).toEqual(FRAMED);
    const restored: Question = (await alice.put(url, putBody(cleared, { imageDisplay: FRAMED }))).body.question;

    // Duplicate the question: the copy keeps the picture and its framing.
    const dup = await alice.post(`/api/quizzes/${quiz.id}/questions/${restored.id}/duplicate`);
    expect(dup.status).toBe(201);
    expect(dup.body.question.imageDisplay).toEqual(FRAMED);
    expect(dup.body.question.imageKey).toBe(restored.imageKey);

    // Duplicate the quiz: new image keys, same framing; the question without a picture stays null.
    const copy = await alice.post(`/api/quizzes/${quiz.id}/duplicate`);
    expect(copy.status).toBe(201);
    const [c0, c1, c2] = (copy.body.quiz as QuizDraft).questions;
    expect(c0.imageKey).not.toBe(restored.imageKey);
    expect(c0.imageDisplay).toEqual(FRAMED);
    expect(c1.imageDisplay).toEqual(FRAMED);
    expect(c2.imageDisplay).toBeNull();
  });

  it('live games read the settings from the snapshot; snapshots published before the field existed still play (original look)', async () => {
    const { quiz, question } = await imageQuestion('Framing live');
    await alice.put(`/api/quizzes/${quiz.id}/questions/${question.id}`, putBody(question, { imageDisplay: FRAMED }));
    expect((await alice.post(`/api/quizzes/${quiz.id}/publish`)).status).toBe(200);

    async function firstShownQuestion(snapshotVersion: number) {
      const created = await alice.post<SessionCreated>(`/api/quizzes/${quiz.id}/sessions`, { snapshotVersion });
      expect(created.status).toBe(201);
      const host = await connectSocket(srv.baseUrl, '/game', alice.cookie);
      const display = await connectSocket(srv.baseUrl, '/game');
      try {
        expect(await emitAck(host, 'host:attach', { sessionId: created.body.sessionId })).toEqual({ ok: true });
        expect(await emitAck(display, 'display:attach', { sessionId: created.body.sessionId })).toEqual({ ok: true });
        const shown = waitFor<SessionStateMessage<DisplayView>>(display, 'session_state', (m) => !!m.view.question);
        expect(await emitAck(host, 'host:action', { sessionId: created.body.sessionId, action: 'start' })).toEqual({ ok: true });
        const q = (await shown).view.question!;
        await emitAck(host, 'host:action', { sessionId: created.body.sessionId, action: 'cancel' });
        return q;
      } finally {
        host.close();
        display.close();
      }
    }

    const live = await firstShownQuestion(1);
    expect(live.imageUrl).toBeTruthy();
    expect(live.imageDisplay).toEqual(FRAMED);

    // A snapshot written before image settings existed: the same JSON without the imageDisplay field.
    const v1 = JSON.parse(one<{ content: string }>(srv.app.ctx.db, 'SELECT content FROM quiz_snapshots WHERE quiz_id = ? AND version = 1', quiz.id)!.content) as QuizSnapshot;
    for (const q of v1.questions) delete q.imageDisplay;
    expect((await alice.post(`/api/quizzes/${quiz.id}/publish`)).status).toBe(200); // v2
    run(srv.app.ctx.db, 'UPDATE quiz_snapshots SET content = ? WHERE quiz_id = ? AND version = 2', JSON.stringify({ ...v1, version: 2 }), quiz.id);
    const legacy = await firstShownQuestion(2);
    expect(legacy.imageUrl).toBeTruthy();
    expect(legacy.imageDisplay ?? null).toBeNull();
  });

  it('reads stored values defensively (bad JSON or the original look -> null, partial values filled in)', () => {
    expect(parseImageDisplay(null)).toBeNull();
    expect(parseImageDisplay('not json')).toBeNull();
    expect(parseImageDisplay('42')).toBeNull();
    expect(parseImageDisplay(JSON.stringify(DEFAULT_IMAGE_DISPLAY))).toBeNull();
    expect(parseImageDisplay(JSON.stringify({ stage: { zoom: 9, fit: 'cover' } }))).toEqual({
      ...DEFAULT_IMAGE_DISPLAY,
      stage: { ...DEFAULT_IMAGE_DISPLAY.stage, fit: 'cover', zoom: 3 },
    });
  });
});
