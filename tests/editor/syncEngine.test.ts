/**
 * End-to-end verification of QuizSyncEngine against a real Rally server (in-process).
 * Alice runs the engine (browser stand-in); Bob edits concurrently over plain HTTP.
 *
 * Tests run in order and share one quiz. Races are staged by holding back engine requests or
 * responses (see `net`). Run with: npx vitest run tests/editor/syncEngine.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiClient, PNG_1x1, startTestServer, type TestServer } from '../helpers.ts';
import { DEFAULT_IMAGE_DISPLAY } from '../../shared/imageDisplay.ts';
import type { ImageDisplay, Question, QuizDraft } from '../../shared/types.ts';
import { QuizSyncEngine, sameContent, type SyncNotice } from '../../client/src/pages/editor/syncEngine.ts';
import { contentOf, sameImageDisplay } from '../../client/src/pages/editor/editorModel.ts';

const FRAMING_A: ImageDisplay = {
  stage: { fit: 'cover', zoom: 1.5, x: 20, y: 40, size: 'large' },
  phone: { fit: 'contain', zoom: 1, x: 50, y: 50, size: 'small', show: true },
};
const FRAMING_B: ImageDisplay = { ...FRAMING_A, phone: { ...FRAMING_A.phone, show: false } };
const FRAMING_C: ImageDisplay = { ...FRAMING_A, stage: { ...FRAMING_A.stage, size: 'small', zoom: 2 } };

/** delayRequestMs / delayResponseMs apply to engine requests matching delayMethod (and delayPath, if set). */
const net = vi.hoisted(() => ({ base: '', cookie: '', offline: false, delayRequestMs: 0, delayResponseMs: 0, delayMethod: 'PUT', delayPath: '' }));

function resetDelays(): void {
  net.delayRequestMs = 0;
  net.delayResponseMs = 0;
  net.delayMethod = 'PUT';
  net.delayPath = '';
}

vi.mock('../../client/src/lib/socket.ts', async () => {
  const { io } = await import('socket.io-client');
  return {
    connectNamespace: (ns: string) =>
      io(net.base + ns, { transports: ['websocket'], forceNew: true, reconnection: true, reconnectionDelay: 100, extraHeaders: { cookie: net.cookie } }),
    emitWithAck: (socket: any, event: string, payload: unknown, timeoutMs = 8000) =>
      new Promise((resolve, reject) => socket.timeout(timeoutMs).emit(event, payload, (err: Error | null, res: unknown) => (err ? reject(err) : resolve(res)))),
  };
});

// Engine requests use relative URLs: route them to the test server with the engine user's cookie.
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  if (typeof input === 'string' && input.startsWith('/')) {
    if (net.offline) throw new TypeError('Failed to fetch');
    const delayed = init.method === net.delayMethod && input.includes(net.delayPath);
    if (delayed && net.delayRequestMs) await new Promise((r) => setTimeout(r, net.delayRequestMs));
    const res = await realFetch(net.base + input, { ...init, headers: { ...(init.headers as Record<string, string>), cookie: net.cookie } });
    if (delayed && net.delayResponseMs) await new Promise((r) => setTimeout(r, net.delayResponseMs));
    return res;
  }
  return realFetch(input, init);
}) as typeof fetch;

async function until<T>(fn: () => T | undefined | null | false, label: string, timeoutMs = 6000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`timeout: ${label}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function untilAsync<T>(fn: () => Promise<T | undefined | null | false>, label: string, timeoutMs = 6000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`timeout: ${label}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function putBody(q: Question, overrides: Record<string, unknown> = {}) {
  const { id: _i, revision, position: _p, updatedAt: _u, updatedBy: _b, ...content } = q;
  return { ...content, baseRevision: revision, ...overrides };
}

let srv: TestServer;
let alice: ApiClient;
let bob: ApiClient;
let aliceId: string;
let bobId: string;
let quizId: string;
let engine: QuizSyncEngine;
const notices: SyncNotice[] = [];

async function serverQuiz(): Promise<QuizDraft> {
  return (await alice.get(`/api/quizzes/${quizId}`)).body.quiz;
}

beforeAll(async () => {
  srv = await startTestServer();
  net.base = srv.baseUrl;
  alice = new ApiClient(srv.baseUrl);
  bob = new ApiClient(srv.baseUrl);
  aliceId = (await alice.register('alice@example.test', 'password123', 'Alice')).body.user.id;
  bobId = (await bob.register('bob@example.test', 'password123', 'Bob')).body.user.id;
  quizId = (await alice.post('/api/quizzes', { title: 'Sync quiz' })).body.quiz.id;
  for (const type of ['single', 'multi', 'truefalse']) await alice.post(`/api/quizzes/${quizId}/questions`, { type });
  const invite = (await alice.post(`/api/quizzes/${quizId}/invites`, { role: 'editor' })).body;
  expect((await bob.post(`/api/invites/${invite.token}/redeem`)).status).toBe(200);
  net.cookie = alice.cookie;
  engine = new QuizSyncEngine(quizId, aliceId, (n) => notices.push(n));
  engine.start();
});

afterAll(async () => {
  engine?.stop();
  globalThis.fetch = realFetch;
  await srv?.close();
});

describe('QuizSyncEngine against the real server', () => {
  it('loads the draft and joins the editor room', async () => {
    const s = await until(() => engine.getSnapshot().phase === 'ready' && engine.getSnapshot(), 'ready');
    expect(s.order).toHaveLength(3);
    expect(s.meta?.title).toBe('Sync quiz');
    expect(s.quiz?.role).toBe('owner');
    await until(() => engine.getSnapshot().socket === 'online' && engine.getSnapshot().presence.some((p) => p.displayName === 'Alice'), 'presence');
  });

  it('autosaves local edits with baseRevision and keeps local text as typed', async () => {
    const id = engine.getSnapshot().order[0];
    const rev0 = engine.getSnapshot().questions[id].server.revision;
    engine.editQuestion(id, (c) => ({ ...c, prompt: 'Which planet has the most moons? ' }));
    expect(engine.getSnapshot().saveStatus).toBe('saving');
    await until(() => engine.getSnapshot().saveStatus === 'saved', 'saved');
    const v = engine.getSnapshot().questions[id];
    expect(v.server.revision).toBe(rev0 + 1);
    expect(v.local.prompt).toBe('Which planet has the most moons? '); // not trimmed under the cursor
    expect((await serverQuiz()).questions[0].prompt).toBe('Which planet has the most moons?');
  });

  it('adopts a remote change when the question is clean, with an "Updated by" flash', async () => {
    const id = engine.getSnapshot().order[0];
    const q = (await serverQuiz()).questions.find((x) => x.id === id)!;
    expect((await bob.put(`/api/quizzes/${quizId}/questions/${id}`, putBody(q, { prompt: 'Bob rewrote this' }))).status).toBe(200);
    await until(() => engine.getSnapshot().questions[id].local.prompt === 'Bob rewrote this', 'remote adopt');
    expect(engine.getSnapshot().questions[id].updatedBy).toBe('Bob');
    expect(engine.getSnapshot().questions[id].dirty).toBe(false);
  });

  it('turns a concurrent edit into a conflict; Keep mine re-saves on the new revision', async () => {
    const id = engine.getSnapshot().order[0];
    engine.editQuestion(id, (c) => ({ ...c, prompt: 'Alice version' }));
    // Bob saves before Alice's debounce fires.
    const q = (await serverQuiz()).questions.find((x) => x.id === id)!;
    expect((await bob.put(`/api/quizzes/${quizId}/questions/${id}`, putBody(q, { prompt: 'Bob version' }))).status).toBe(200);
    const s = await until(() => engine.getSnapshot().conflictIds.length > 0 && engine.getSnapshot(), 'conflict');
    expect(s.saveStatus).toBe('conflict');
    expect(s.questions[id].conflict?.prompt).toBe('Bob version');
    expect(s.questions[id].local.prompt).toBe('Alice version'); // nothing silently overwritten
    engine.resolveConflict(id, 'mine');
    await until(() => engine.getSnapshot().saveStatus === 'saved', 'saved after keep mine');
    expect((await serverQuiz()).questions.find((x) => x.id === id)!.prompt).toBe('Alice version');
  });

  it('Use theirs discards local edits and adopts the server version', async () => {
    const id = engine.getSnapshot().order[0];
    engine.editQuestion(id, (c) => ({ ...c, prompt: 'Alice again' }));
    const q = (await serverQuiz()).questions.find((x) => x.id === id)!;
    await bob.put(`/api/quizzes/${quizId}/questions/${id}`, putBody(q, { prompt: 'Bob again' }));
    await until(() => engine.getSnapshot().conflictIds.length > 0, 'conflict 2');
    engine.resolveConflict(id, 'theirs');
    const v = engine.getSnapshot().questions[id];
    expect(v.local.prompt).toBe('Bob again');
    expect(v.dirty).toBe(false);
    expect(engine.getSnapshot().saveStatus).toBe('saved');
    expect(engine.hasUnsavedChanges()).toBe(false);
  });

  it('treats the echo of its own save (arriving before the HTTP response) as no change', async () => {
    const id = engine.getSnapshot().order[0];
    net.delayResponseMs = 400;
    try {
      engine.editQuestion(id, (c) => ({ ...c, prompt: 'Echo test' }));
      await until(() => engine.getSnapshot().questions[id].saving, 'in flight');
      await until(() => !engine.getSnapshot().questions[id].saving, 'response', 4000);
    } finally {
      net.delayResponseMs = 0;
    }
    const v = engine.getSnapshot().questions[id];
    expect(v.remoteChangeBy).toBeNull();
    expect(v.conflict).toBeNull();
    expect(v.dirty).toBe(false);
    expect(engine.getSnapshot().saveStatus).toBe('saved');
  });

  it('a remote save that lands while our request is in flight becomes a conflict, not an overwrite', async () => {
    const id = engine.getSnapshot().order[0];
    net.delayRequestMs = 400;
    try {
      engine.editQuestion(id, (c) => ({ ...c, prompt: 'Slow Alice' }));
      await until(() => engine.getSnapshot().questions[id].saving, 'in flight');
      const q = (await serverQuiz()).questions.find((x) => x.id === id)!;
      expect((await bob.put(`/api/quizzes/${quizId}/questions/${id}`, putBody(q, { prompt: 'Fast Bob' }))).status).toBe(200);
      await until(() => engine.getSnapshot().conflictIds.includes(id), 'conflict', 4000);
    } finally {
      net.delayRequestMs = 0;
    }
    expect((await serverQuiz()).questions.find((x) => x.id === id)!.prompt).toBe('Fast Bob');
    expect(engine.getSnapshot().questions[id].local.prompt).toBe('Slow Alice');
    engine.resolveConflict(id, 'theirs');
    expect(engine.getSnapshot().saveStatus).toBe('saved');
  });

  it('applies remote structure changes: add (positioned) and reorder', async () => {
    const before = [...engine.getSnapshot().order];
    const res = await bob.post(`/api/quizzes/${quizId}/questions`, { type: 'poll', afterQuestionId: before[0] });
    expect(res.status).toBe(201);
    const newId = res.body.question.id as string;
    await until(() => engine.getSnapshot().order.includes(newId), 'remote add');
    expect(engine.getSnapshot().order).toEqual([before[0], newId, ...before.slice(1)]);
    const reversed = [...engine.getSnapshot().order].reverse();
    expect((await bob.put(`/api/quizzes/${quizId}/order`, { questionIds: reversed })).status).toBe(200);
    await until(() => engine.getSnapshot().order.join() === reversed.join(), 'remote reorder');
  });

  it('reorders locally (Move up/down) and persists the order', async () => {
    const before = [...engine.getSnapshot().order];
    expect(engine.move(before[1], -1)).toBe(true);
    expect(engine.move(before[0], 1)).toBe(true); // second move queued while first is in flight
    await until(() => engine.getSnapshot().saveStatus === 'saved', 'order saved');
    const server = (await serverQuiz()).questions.map((q) => q.id);
    expect(server).toEqual(engine.getSnapshot().order);
    expect(engine.move(engine.getSnapshot().order[0], -1)).toBe(false);
  });

  it('adopts a co-editor reorder that lands while our own reorder is in flight (no further edits needed)', async () => {
    await until(() => engine.getSnapshot().saveStatus === 'saved', 'settled');
    const before = [...engine.getSnapshot().order];
    expect(before.length).toBeGreaterThanOrEqual(3);
    const mine = [before[1], before[0], ...before.slice(2)];
    const theirs = [...before].reverse();
    net.delayMethod = 'PUT';
    net.delayPath = '/order';
    net.delayResponseMs = 800;
    try {
      engine.reorder(mine);
      // Our PUT has committed (its response is held back); Bob reorders right after, and his
      // broadcast reaches us before our response does.
      await untilAsync(async () => (await serverQuiz()).questions.map((q) => q.id).join() === mine.join(), 'our order committed');
      expect((await bob.put(`/api/quizzes/${quizId}/order`, { questionIds: theirs })).status).toBe(200);
      await until(() => engine.getSnapshot().saveStatus === 'saved', 'our order response handled', 4000);
    } finally {
      resetDelays();
    }
    await until(() => engine.getSnapshot().order.join() === theirs.join(), 'co-editor order adopted', 4000);
    expect((await serverQuiz()).questions.map((q) => q.id)).toEqual(theirs);
  });

  it('adds, duplicates (after flushing edits) and deletes questions', async () => {
    const first = engine.getSnapshot().order[0];
    const added = await engine.addQuestion('multi', first);
    expect(added).toBeTruthy();
    expect(engine.getSnapshot().order[1]).toBe(added);
    engine.editQuestion(added!, (c) => ({ ...c, prompt: 'Duplicate me' }));
    const copy = await engine.duplicateQuestion(added!);
    expect(copy).toBeTruthy();
    expect(engine.getSnapshot().order[2]).toBe(copy);
    expect(engine.getSnapshot().questions[copy!].local.prompt).toBe('Duplicate me');
    await engine.deleteQuestion(copy!);
    await engine.deleteQuestion(added!);
    expect(engine.getSnapshot().order).not.toContain(added);
    const server = (await serverQuiz()).questions.map((q) => q.id);
    expect(server).toEqual(engine.getSnapshot().order);
  });

  it('offers to restore a question deleted remotely while it had unsaved edits', async () => {
    const target = engine.getSnapshot().order[engine.getSnapshot().order.length - 1];
    notices.length = 0;
    engine.editQuestion(target, (c) => ({ ...c, prompt: 'Unsaved work' }));
    expect((await bob.delete(`/api/quizzes/${quizId}/questions/${target}`)).status).toBe(200);
    const notice = await until(() => notices.find((n) => n.action?.label === 'Restore my version'), 'restore notice');
    expect(engine.getSnapshot().order).not.toContain(target);
    notice.action!.onClick();
    await until(() => notices.find((n) => n.message === 'Your version of the question was restored.'), 'restored notice');
    expect(Object.values(engine.getSnapshot().questions).some((q) => q.local.prompt === 'Unsaved work')).toBe(true);
    const restored = (await serverQuiz()).questions.find((q) => q.prompt === 'Unsaved work');
    expect(restored).toBeTruthy();
  });

  it('meta conflict adopts the server values and offers "Use mine instead"', async () => {
    notices.length = 0;
    engine.editMeta({ title: 'Alice title' });
    const q = await serverQuiz();
    expect((await bob.patch(`/api/quizzes/${quizId}`, { title: 'Bob title', description: '', baseRevision: q.metaRevision })).status).toBe(200);
    const notice = await until(() => notices.find((n) => n.action?.label === 'Use mine instead'), 'meta notice');
    expect(engine.getSnapshot().meta?.title).toBe('Bob title');
    notice.action!.onClick();
    await until(() => engine.getSnapshot().saveStatus === 'saved' && engine.getSnapshot().meta?.title === 'Alice title', 'mine applied');
    expect((await serverQuiz()).title).toBe('Alice title');
  });

  it('meta: our description edit and a co-editor title edit both survive, with no notice', async () => {
    await until(() => engine.getSnapshot().saveStatus === 'saved', 'settled');
    notices.length = 0;
    engine.editMeta({ description: 'Alice wrote this description' });
    // Bob renames the quiz before our debounced save goes out, so our PATCH gets a 409.
    const q = await serverQuiz();
    expect((await bob.patch(`/api/quizzes/${quizId}`, { title: 'Bob better title', description: q.description, baseRevision: q.metaRevision })).status).toBe(200);
    await until(() => {
      const s = engine.getSnapshot();
      return s.saveStatus === 'saved' && s.meta?.title === 'Bob better title' && s.meta?.description === 'Alice wrote this description';
    }, 'merged');
    const server = await serverQuiz();
    expect(server.title).toBe('Bob better title');
    expect(server.description).toBe('Alice wrote this description');
    expect(notices.filter((n) => n.tone === 'warning' || n.action)).toEqual([]);
  });

  it('meta: on a real conflict, "Use mine instead" re-applies only the conflicting field', async () => {
    await until(() => engine.getSnapshot().saveStatus === 'saved', 'settled');
    notices.length = 0;
    engine.editMeta({ title: 'Alice title again' });
    const q = await serverQuiz();
    // Bob changes both fields; only the title conflicts with ours.
    expect((await bob.patch(`/api/quizzes/${quizId}`, { title: 'Bob title again', description: 'Bob description', baseRevision: q.metaRevision })).status).toBe(200);
    const notice = await until(() => notices.find((n) => n.action?.label === 'Use mine instead'), 'conflict notice');
    expect(notice.title).toBe('Someone else changed the title');
    expect(notice.message).toContain('Alice title again');
    expect(engine.getSnapshot().meta).toMatchObject({ title: 'Bob title again', description: 'Bob description' });
    notice.action!.onClick();
    await until(() => engine.getSnapshot().saveStatus === 'saved' && engine.getSnapshot().meta?.title === 'Alice title again', 'mine applied');
    const server = await serverQuiz();
    expect(server.title).toBe('Alice title again');
    expect(server.description).toBe('Bob description'); // Bob's description is not reverted
  });

  it('meta: typing while a conflicting save is in flight keeps the typed text and offers "Use theirs instead"', async () => {
    await until(() => engine.getSnapshot().saveStatus === 'saved', 'settled');
    notices.length = 0;
    net.delayMethod = 'PATCH';
    net.delayRequestMs = 500;
    let notice: SyncNotice;
    try {
      engine.editMeta({ title: 'Quarterly' });
      await until(() => engine.getSnapshot().meta?.saving, 'meta save in flight');
      const q = await serverQuiz();
      expect((await bob.patch(`/api/quizzes/${quizId}`, { title: 'Bob', description: q.description, baseRevision: q.metaRevision })).status).toBe(200);
      engine.editMeta({ title: 'Quarterly Review 2026' }); // still typing while the request is in flight
      notice = await until(() => notices.find((n) => n.action?.label === 'Use theirs instead'), 'typing conflict notice', 4000);
      expect(engine.getSnapshot().meta?.title).toBe('Quarterly Review 2026'); // input not yanked
      expect(notice.message).toContain('Bob');
    } finally {
      resetDelays();
    }
    expect(notices.some((n) => n.action?.label === 'Use mine instead')).toBe(false);
    await until(() => engine.getSnapshot().saveStatus === 'saved', 'typed title saved');
    expect((await serverQuiz()).title).toBe('Quarterly Review 2026');
    notice.action!.onClick();
    await until(() => engine.getSnapshot().saveStatus === 'saved' && engine.getSnapshot().meta?.title === 'Bob', 'theirs applied');
    expect((await serverQuiz()).title).toBe('Bob');
  });

  it('meta: typing in the description mid-save does not push our stale title over a co-editor rename', async () => {
    await until(() => engine.getSnapshot().saveStatus === 'saved', 'settled');
    notices.length = 0;
    net.delayMethod = 'PATCH';
    net.delayRequestMs = 500;
    let notice: SyncNotice;
    try {
      engine.editMeta({ title: 'Alice solo title' });
      await until(() => engine.getSnapshot().meta?.saving, 'meta save in flight');
      const q = await serverQuiz();
      expect((await bob.patch(`/api/quizzes/${quizId}`, { title: 'Bob solo title', description: q.description, baseRevision: q.metaRevision })).status).toBe(200);
      engine.editMeta({ description: 'Typed during the save' }); // a different field than the one in flight
      notice = await until(() => notices.find((n) => n.action?.label === 'Use mine instead'), 'title conflict notice', 4000);
    } finally {
      resetDelays();
    }
    expect(notice.title).toBe('Someone else changed the title');
    expect(notice.message).toContain('Alice solo title');
    expect(notices.some((n) => n.action?.label === 'Use theirs instead')).toBe(false);
    expect(engine.getSnapshot().meta).toMatchObject({ title: 'Bob solo title', description: 'Typed during the save' });
    await until(() => engine.getSnapshot().saveStatus === 'saved', 'description saved');
    let server = await serverQuiz();
    expect(server.title).toBe('Bob solo title'); // Bob's rename is not overwritten
    expect(server.description).toBe('Typed during the save');
    notice.action!.onClick();
    await until(() => engine.getSnapshot().saveStatus === 'saved' && engine.getSnapshot().meta?.title === 'Alice solo title', 'mine applied');
    server = await serverQuiz();
    expect(server.title).toBe('Alice solo title');
    expect(server.description).toBe('Typed during the save');
  });

  it('meta: when both fields conflict, only the field typed in mid-save keeps the typed text', async () => {
    await until(() => engine.getSnapshot().saveStatus === 'saved', 'settled');
    notices.length = 0;
    net.delayMethod = 'PATCH';
    net.delayRequestMs = 500;
    let adoptedNotice: SyncNotice;
    let keptNotice: SyncNotice;
    try {
      engine.editMeta({ title: 'Alice mixed title' });
      await until(() => engine.getSnapshot().meta?.saving, 'meta save in flight');
      const q = await serverQuiz();
      expect((await bob.patch(`/api/quizzes/${quizId}`, { title: 'Bob mixed title', description: 'Bob mixed description', baseRevision: q.metaRevision })).status).toBe(200);
      engine.editMeta({ description: 'Alice typing the description' });
      adoptedNotice = await until(() => notices.find((n) => n.action?.label === 'Use mine instead'), 'adopted notice', 4000);
      keptNotice = await until(() => notices.find((n) => n.action?.label === 'Use theirs instead'), 'kept notice', 4000);
    } finally {
      resetDelays();
    }
    expect(adoptedNotice.title).toBe('Someone else changed the title');
    expect(adoptedNotice.message).toContain('Alice mixed title');
    expect(adoptedNotice.message).not.toContain('description');
    expect(keptNotice.title).toBe('Someone else changed the description too');
    expect(keptNotice.message).toContain('Bob mixed description');
    expect(keptNotice.message).not.toContain('title');
    expect(engine.getSnapshot().meta).toMatchObject({ title: 'Bob mixed title', description: 'Alice typing the description' });
    await until(() => engine.getSnapshot().saveStatus === 'saved', 'typed description saved');
    const server = await serverQuiz();
    expect(server.title).toBe('Bob mixed title');
    expect(server.description).toBe('Alice typing the description');
  });

  it('retries with backoff while offline and recovers', async () => {
    const id = engine.getSnapshot().order[0];
    net.offline = true;
    engine.editQuestion(id, (c) => ({ ...c, explanation: 'Written offline' }));
    await until(() => engine.getSnapshot().saveStatus === 'offline', 'offline status', 4000);
    expect(engine.hasUnsavedChanges()).toBe(true);
    net.offline = false;
    engine.retryAllNow();
    await until(() => engine.getSnapshot().saveStatus === 'saved', 'recovered');
    expect((await serverQuiz()).questions.find((q) => q.id === id)!.explanation).toBe('Written offline');
  });

  it('image framing: autosaves an edit, then adopts a co-editor’s framing change', async () => {
    await until(() => engine.getSnapshot().saveStatus === 'saved', 'settled');
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(PNG_1x1)], { type: 'image/png' }), 'pic.png');
    const up = await alice.request('POST', `/api/quizzes/${quizId}/media`, undefined, { form });
    expect(up.status).toBe(201);
    const id = engine.getSnapshot().order[0];
    engine.editQuestion(id, (c) => ({ ...c, imageKey: up.body.key, imageAlt: 'Saturn and its rings', imageDisplay: null }));
    await until(() => engine.getSnapshot().saveStatus === 'saved', 'image saved');

    engine.editQuestion(id, (c) => ({ ...c, imageDisplay: FRAMING_A }));
    expect(engine.getSnapshot().questions[id].dirty).toBe(true);
    await until(() => engine.getSnapshot().saveStatus === 'saved', 'framing saved');
    expect((await serverQuiz()).questions.find((q) => q.id === id)!.imageDisplay).toEqual(FRAMING_A);
    expect(engine.getSnapshot().questions[id].server.imageDisplay).toEqual(FRAMING_A);

    const q = (await serverQuiz()).questions.find((x) => x.id === id)!;
    expect((await bob.put(`/api/quizzes/${quizId}/questions/${id}`, putBody(q, { imageDisplay: FRAMING_B }))).status).toBe(200);
    await until(() => sameImageDisplay(engine.getSnapshot().questions[id].local.imageDisplay, FRAMING_B), 'remote framing adopted');
    expect(engine.getSnapshot().questions[id].dirty).toBe(false);
    expect(engine.getSnapshot().questions[id].updatedBy).toBe('Bob');
  });

  it('image framing: a concurrent framing change is a conflict (Keep mine wins); identical edits need no decision', async () => {
    await until(() => engine.getSnapshot().saveStatus === 'saved', 'settled');
    const id = engine.getSnapshot().order[0];
    engine.editQuestion(id, (c) => ({ ...c, imageDisplay: FRAMING_A }));
    let q = (await serverQuiz()).questions.find((x) => x.id === id)!;
    expect((await bob.put(`/api/quizzes/${quizId}/questions/${id}`, putBody(q, { imageDisplay: FRAMING_C }))).status).toBe(200);
    await until(() => engine.getSnapshot().conflictIds.includes(id), 'framing conflict');
    expect(engine.getSnapshot().questions[id].conflict?.imageDisplay).toEqual(FRAMING_C);
    expect(engine.getSnapshot().questions[id].local.imageDisplay).toEqual(FRAMING_A);
    engine.resolveConflict(id, 'mine');
    await until(() => engine.getSnapshot().saveStatus === 'saved', 'keep mine saved');
    expect((await serverQuiz()).questions.find((x) => x.id === id)!.imageDisplay).toEqual(FRAMING_A);

    // Both sides pick the same framing: the 409 resolves itself.
    notices.length = 0;
    engine.editQuestion(id, (c) => ({ ...c, imageDisplay: FRAMING_C }));
    q = (await serverQuiz()).questions.find((x) => x.id === id)!;
    expect((await bob.put(`/api/quizzes/${quizId}/questions/${id}`, putBody(q, { imageDisplay: FRAMING_C }))).status).toBe(200);
    await until(() => engine.getSnapshot().saveStatus === 'saved' && engine.getSnapshot().questions[id].server.revision > q.revision, 'identical resolved');
    expect(engine.getSnapshot().conflictIds).toEqual([]);

    // Resetting to the original look stores null and leaves nothing unsaved.
    engine.editQuestion(id, (c) => ({ ...c, imageDisplay: DEFAULT_IMAGE_DISPLAY }));
    await until(() => engine.getSnapshot().saveStatus === 'saved', 'reset saved');
    expect((await serverQuiz()).questions.find((x) => x.id === id)!.imageDisplay).toBeNull();
    expect(engine.hasUnsavedChanges()).toBe(false);
  });

  it('sameContent compares image framing (null = an object equal to the original look)', () => {
    const base = contentOf((engine.getSnapshot().questions[engine.getSnapshot().order[0]]).server);
    const withImage = { ...base, imageKey: 'abcdefghijklmnopqrstuv.png' };
    expect(sameContent({ ...withImage, imageDisplay: null }, { ...withImage, imageDisplay: DEFAULT_IMAGE_DISPLAY })).toBe(true);
    expect(sameContent({ ...withImage, imageDisplay: null }, { ...withImage, imageDisplay: undefined })).toBe(true);
    expect(sameContent({ ...withImage, imageDisplay: FRAMING_A }, { ...withImage, imageDisplay: FRAMING_A })).toBe(true);
    expect(sameContent({ ...withImage, imageDisplay: FRAMING_A }, { ...withImage, imageDisplay: FRAMING_B })).toBe(false);
    expect(sameContent({ ...withImage, imageDisplay: null }, { ...withImage, imageDisplay: FRAMING_A })).toBe(false);
    // Without a picture the framing is irrelevant (the server stores none).
    expect(sameContent({ ...base, imageKey: null, imageDisplay: null }, { ...base, imageKey: null, imageDisplay: FRAMING_A })).toBe(true);
  });

  it('an image upload in progress counts as unsaved work, and flushAll waits for its result', async () => {
    await until(() => engine.getSnapshot().saveStatus === 'saved', 'settled');
    expect(engine.hasUnsavedChanges()).toBe(false);
    const id = engine.getSnapshot().order[0];
    const finish = engine.beginUpload();
    expect(engine.hasUnsavedChanges()).toBe(true);
    expect(engine.getSnapshot().saveStatus).toBe('saving');
    expect(engine.unsavedSummary()).toMatchObject({ ok: false, uploading: 1 });
    // The upload finishes a moment later: its result is applied as an edit, then it reports done.
    setTimeout(() => {
      engine.editQuestion(id, (c) => ({ ...c, explanation: 'Set when the upload finished' }));
      finish();
    }, 300);
    const summary = await engine.flushAll();
    expect(summary.ok).toBe(true);
    expect(engine.hasUnsavedChanges()).toBe(false);
    expect((await serverQuiz()).questions.find((q) => q.id === id)!.explanation).toBe('Set when the upload finished');
  });

  it('publish reports issues (422), then publishes once fixed', async () => {
    const out1 = await engine.publish();
    expect(out1.kind).toBe('invalid');
    // Fix every question locally, then publish again.
    for (const id of engine.getSnapshot().order) {
      engine.editQuestion(id, (c) => ({
        ...c,
        prompt: c.prompt.trim() || 'Filled in',
        options: c.options.map((o, i) => ({ ...o, text: o.text.trim() || `Answer ${i + 1}`, isCorrect: c.type === 'poll' ? false : c.type === 'multi' ? i === 0 || o.isCorrect : i === 0 })),
      }));
    }
    const out2 = await engine.publish();
    expect(out2.kind).toBe('published');
    expect(engine.getSnapshot().quiz?.status).toBe('published');
    expect(engine.getSnapshot().quiz?.hasUnpublishedChanges).toBe(false);
  });

  it('a co-editor save whose broadcast overtakes our publish response keeps "unpublished changes"', async () => {
    await until(() => engine.getSnapshot().saveStatus === 'saved', 'settled');
    const id = engine.getSnapshot().order[0];
    const v0 = (await serverQuiz()).publishedVersion ?? 0;
    net.delayMethod = 'POST';
    net.delayPath = '/publish';
    net.delayResponseMs = 800;
    let outcome: Awaited<ReturnType<QuizSyncEngine['publish']>>;
    try {
      const publishing = engine.publish();
      await untilAsync(async () => ((await serverQuiz()).publishedVersion ?? 0) > v0, 'publish committed');
      // Bob saves after the publish committed; his broadcast arrives before our publish response.
      const q = (await serverQuiz()).questions.find((x) => x.id === id)!;
      expect((await bob.put(`/api/quizzes/${quizId}/questions/${id}`, putBody(q, { prompt: 'Bob changed after publish' }))).status).toBe(200);
      await until(() => engine.getSnapshot().questions[id].local.prompt === 'Bob changed after publish', 'co-editor save applied');
      outcome = await publishing;
    } finally {
      resetDelays();
    }
    expect(outcome.kind).toBe('published');
    expect((await serverQuiz()).hasUnpublishedChanges).toBe(true);
    expect(engine.getSnapshot().quiz?.hasUnpublishedChanges).toBe(true);
    await sleep(300); // the follow-up resync agrees
    expect(engine.getSnapshot().quiz?.hasUnpublishedChanges).toBe(true);
    // Start live game decides from refreshPublishState(), which asks the server.
    expect((await engine.refreshPublishState())?.hasUnpublishedChanges).toBe(true);
  });

  it('after leaving the editor, "Restore my version" and a late image upload still save', async () => {
    const notices2: SyncNotice[] = [];
    const engine2 = new QuizSyncEngine(quizId, aliceId, (n) => notices2.push(n));
    engine2.start();
    try {
      await until(() => {
        const s = engine2.getSnapshot();
        return s.phase === 'ready' && s.socket === 'online' && s.presence.length > 0;
      }, 'second tab ready');
      const order = engine2.getSnapshot().order;
      const target = order[order.length - 1];
      const other = order[0];
      engine2.editQuestion(target, (c) => ({ ...c, prompt: 'Restore me after leaving' }));
      expect((await bob.delete(`/api/quizzes/${quizId}/questions/${target}`)).status).toBe(200);
      const restore = await until(() => notices2.find((n) => n.action?.label === 'Restore my version'), 'restore notice');
      // An image upload is still running when the user leaves the editor.
      const finishUpload = engine2.beginUpload();
      engine2.stop();
      engine2.editQuestion(other, (c) => ({ ...c, explanation: 'Uploaded after leaving' }));
      finishUpload();
      restore.action!.onClick();
      await untilAsync(async () => {
        const quiz = await serverQuiz();
        return quiz.questions.some((q) => q.prompt === 'Restore me after leaving') && quiz.questions.find((q) => q.id === other)?.explanation === 'Uploaded after leaving';
      }, 'saved after stop');
      await until(() => notices2.find((n) => n.message === 'Your version of the question was restored.'), 'restored notice');
      expect(notices2.filter((n) => n.tone === 'error')).toEqual([]);
    } finally {
      engine2.stop();
    }
  });

  it('shows access revoked when the user is removed', async () => {
    // Run a second engine as Bob, then have Alice remove him.
    const saved = net.cookie;
    net.cookie = bob.cookie;
    const bobEngine = new QuizSyncEngine(quizId, bobId, () => undefined);
    bobEngine.start();
    await until(() => bobEngine.getSnapshot().socket === 'online' && bobEngine.getSnapshot().phase === 'ready' && bobEngine.getSnapshot().presence.length > 0, 'bob ready');
    net.cookie = saved;
    expect((await alice.delete(`/api/quizzes/${quizId}/collaborators/${bobId}`)).status).toBe(204);
    await until(() => bobEngine.getSnapshot().accessRevoked, 'revoked');
    bobEngine.stop();
  });
});
