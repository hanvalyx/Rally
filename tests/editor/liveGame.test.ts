/**
 * Dashboard "Start live game": the publish decision uses a fresh GET, never the quiz card loaded
 * earlier — so a co-editor's save made after the dashboard loaded is published and played.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiClient, startTestServer, type TestServer } from '../helpers.ts';
import type { QuizSummary, SessionCreated } from '../../shared/types.ts';
import { publishIfNeeded } from '../../client/src/pages/editor/liveGame.ts';

let srv: TestServer;
let alice: ApiClient;
let bob: ApiClient;
let quizId: string;
let questionId: string;

// Client helpers use relative URLs: route them to the test server as Alice.
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  if (typeof input === 'string' && input.startsWith('/')) {
    return realFetch(srv.baseUrl + input, { ...init, headers: { ...(init.headers as Record<string, string>), cookie: alice.cookie } });
  }
  return realFetch(input, init);
}) as typeof fetch;

beforeAll(async () => {
  srv = await startTestServer();
  alice = new ApiClient(srv.baseUrl);
  bob = new ApiClient(srv.baseUrl);
  await alice.register('alice@example.test', 'password123', 'Alice');
  await bob.register('bob@example.test', 'password123', 'Bob');
  quizId = (await alice.post('/api/quizzes', { title: 'Launch quiz' })).body.quiz.id;
  const q = (await alice.post(`/api/quizzes/${quizId}/questions`, { type: 'truefalse' })).body.question;
  questionId = q.id;
  const ok = await alice.put(`/api/quizzes/${quizId}/questions/${q.id}`, {
    type: q.type,
    prompt: 'Original prompt',
    imageKey: null,
    imageAlt: '',
    durationSec: q.durationSec,
    points: q.points,
    explanation: '',
    options: q.options.map((o: { id: string; text: string }, i: number) => ({ ...o, isCorrect: i === 0 })),
    baseRevision: q.revision,
  });
  expect(ok.status).toBe(200);
  expect((await alice.post(`/api/quizzes/${quizId}/publish`)).status).toBe(200);
  const invite = (await alice.post(`/api/quizzes/${quizId}/invites`, { role: 'editor' })).body;
  expect((await bob.post(`/api/invites/${invite.token}/redeem`)).status).toBe(200);
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  await srv?.close();
});

describe('publishIfNeeded (dashboard Start live game)', () => {
  it('nothing pending → launches the published version without publishing again', async () => {
    const check = await publishIfNeeded(quizId);
    expect(check.published).toBeNull();
    expect(check.quiz.publishedVersion).toBe(1);
  });

  it('publishes a co-editor save made after the dashboard loaded, and the game plays it', async () => {
    // The dashboard card, loaded now, says there is nothing to publish…
    const card = ((await alice.get('/api/quizzes')).body.quizzes as QuizSummary[]).find((x) => x.id === quizId)!;
    expect(card.hasUnpublishedChanges).toBe(false);
    // …then Bob fixes the question.
    const q = (await bob.get(`/api/quizzes/${quizId}`)).body.quiz.questions[0];
    const { id: _id, revision, position: _p, updatedAt: _u, updatedBy: _b, ...content } = q;
    expect((await bob.put(`/api/quizzes/${quizId}/questions/${questionId}`, { ...content, prompt: 'FIXED by Bob', baseRevision: revision })).status).toBe(200);

    const check = await publishIfNeeded(quizId);
    expect(check.quiz.hasUnpublishedChanges).toBe(true);
    expect(check.published?.version).toBe(2);
    const created = (await alice.post(`/api/quizzes/${quizId}/sessions`, {})).body as SessionCreated;
    const snapshot = srv.app.ctx.games.get(created.sessionId)!.snapshot;
    expect(snapshot.version).toBe(2);
    expect(snapshot.questions[0].prompt).toBe('FIXED by Bob');
  });
});
