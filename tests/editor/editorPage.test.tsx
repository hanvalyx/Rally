/**
 * Render QuizEditorPage in its loaded state (useQuizSync mocked with a snapshot): role-aware
 * actions, list, selected question from ?q=, empty and error states.
 * Run with: npx vitest run --config client/src/pages/editor/__verify__/vitest.verify.config.ts
 */
import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { createMemoryRouter, RouterProvider } from 'react-router';
import type { Question, QuestionType } from '../../shared/types.ts';
import { defaultQuestionFields } from '../../shared/validation.ts';
import { AuthProvider } from '../../client/src/lib/auth.tsx';
import { ToastProvider } from '../../client/src/ui/index.ts';
import { contentOf } from '../../client/src/pages/editor/editorModel.ts';
import type { QuestionView, SyncSnapshot } from '../../client/src/pages/editor/syncEngine.ts';

const holder = vi.hoisted(() => ({ snapshot: null as unknown }));
vi.mock('../../client/src/pages/editor/useQuizSync.ts', () => ({
  useQuizSync: () => ({
    snapshot: holder.snapshot,
    engine: { getSnapshot: () => holder.snapshot, hasUnsavedChanges: () => false, focus: () => undefined },
  }),
}));

import QuizEditorPage from '../../client/src/pages/editor/QuizEditorPage.tsx';

function q(type: QuestionType, i: number, prompt: string): Question {
  return { id: `q${i}-xxxxxxxx`, ...defaultQuestionFields(type), imageDisplay: null, prompt, revision: 1, position: i, updatedAt: 0, updatedBy: null };
}
function v(question: Question, extra: Partial<QuestionView> = {}): QuestionView {
  return { id: question.id, server: question, local: contentOf(question), dirty: false, saving: false, retrying: false, error: null, conflict: null, remoteChangeBy: null, updatedBy: null, ...extra };
}

function snapshot(role: 'owner' | 'host' | 'editor', questions: Question[], extra: Partial<SyncSnapshot> = {}): SyncSnapshot {
  return {
    phase: 'ready',
    loadError: null,
    quiz: { id: 'quiz1', role, ownerId: 'u1', ownerName: 'Alice', status: 'published', publishedVersion: 2, hasUnpublishedChanges: true },
    meta: { title: 'Team trivia', description: 'Friday fun', serverTitle: 'Team trivia', serverDescription: 'Friday fun', metaRevision: 3, dirty: false, saving: false, retrying: false, error: null },
    order: questions.map((x) => x.id),
    questions: Object.fromEntries(questions.map((x) => [x.id, v(x)])),
    presence: [
      { userId: 'u1', displayName: 'Alice', questionId: questions[0]?.id ?? null },
      { userId: 'u2', displayName: 'Bob', questionId: questions[0]?.id ?? null },
    ],
    socket: 'online',
    accessRevoked: false,
    saveStatus: 'saved',
    conflictIds: [],
    ...extra,
  };
}

function render(path: string): string {
  const router = createMemoryRouter([{ path: '/quiz/:quizId/edit', element: <QuizEditorPage /> }], { initialEntries: [path] });
  return renderToString(
    <AuthProvider>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </AuthProvider>,
  ).replace(/<!-- -->/g, '');
}

describe('QuizEditorPage (loaded)', () => {
  it('owner sees all actions, list, editor and selected question from ?q=', () => {
    const qs = [q('single', 0, 'Capital of France?'), q('poll', 1, 'Lunch?'), q('truefalse', 2, 'Sky is blue')];
    holder.snapshot = snapshot('owner', qs);
    const html = render(`/quiz/quiz1/edit?q=${qs[1].id}`);
    expect(html).toContain('Team trivia');
    expect(html).toContain('Unpublished changes');
    expect(html).toContain('Preview');
    expect(html).toContain('Share');
    expect(html).toContain('Publish changes');
    expect(html).toContain('Start live game');
    expect(html).toContain('All changes saved');
    expect(html).toContain('Capital of France?');
    expect(html).toContain('Question 2');
    expect(html).toContain('Polls are never scored');
    // No signed-in user during SSR (AuthProvider's effect doesn't run), so nobody is filtered as "me".
    expect(html).toContain('Editing now: Alice, Bob');
    expect(html).toContain('2 people here');
  });

  it('editor role hides Share / Publish / Start; empty quiz shows type picker', () => {
    holder.snapshot = snapshot('editor', []);
    const html = render('/quiz/quiz1/edit');
    expect(html).not.toContain('Start live game');
    expect(html).not.toContain('>Share<');
    expect(html).toContain('Add your first question');
    expect(html).toContain('True or false');
  });

  it('not found + load error states', () => {
    holder.snapshot = { ...snapshot('owner', []), phase: 'error', loadError: { message: 'Quiz not found', notFound: true }, quiz: null, meta: null };
    expect(render('/quiz/quiz1/edit')).toContain('Quiz not found');
    holder.snapshot = { ...snapshot('owner', []), phase: 'error', loadError: { message: 'Network error', notFound: false }, quiz: null, meta: null };
    expect(render('/quiz/quiz1/edit')).toContain('Couldn’t open this quiz');
  });
});
