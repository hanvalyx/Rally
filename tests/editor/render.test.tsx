/**
 * Render smoke test (react-dom/server, no DOM needed): every authoring component renders with
 * realistic data for each question type and state, without throwing.
 * Run with: npx vitest run --config client/src/pages/editor/__verify__/vitest.verify.config.ts
 */
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { createMemoryRouter, RouterProvider } from 'react-router';
import type { ReactNode } from 'react';
import type { Question, QuestionType } from '../../shared/types.ts';
import { defaultQuestionFields } from '../../shared/validation.ts';
import { AuthProvider } from '../../client/src/lib/auth.tsx';
import { ToastProvider } from '../../client/src/ui/index.ts';
import { contentOf, toPublicQuestion } from '../../client/src/pages/editor/editorModel.ts';
import type { MetaView, QuestionView } from '../../client/src/pages/editor/syncEngine.ts';
import { QuestionEditor } from '../../client/src/pages/editor/components/QuestionEditor.tsx';
import { QuestionList } from '../../client/src/pages/editor/components/QuestionList.tsx';
import { PHONE_SINGLE_COLUMN, PhonePreview, ProjectorPreview } from '../../client/src/pages/editor/components/PreviewFrames.tsx';
import { SaveIndicator } from '../../client/src/pages/editor/components/SaveIndicator.tsx';
import { QuizMetaHeader } from '../../client/src/pages/editor/components/QuizMetaHeader.tsx';
import { ConflictDialog } from '../../client/src/pages/editor/components/ConflictDialog.tsx';
import QuizEditorPage from '../../client/src/pages/editor/QuizEditorPage.tsx';
import SharePage from '../../client/src/pages/editor/SharePage.tsx';
import PreviewPage from '../../client/src/pages/editor/PreviewPage.tsx';
import InviteRedeemPage from '../../client/src/pages/editor/InviteRedeemPage.tsx';
import NewQuizPage from '../../client/src/pages/editor/NewQuizPage.tsx';

function question(type: QuestionType, i: number, extra: Partial<Question> = {}): Question {
  return {
    id: `q${i}-xxxxxxxx`,
    ...defaultQuestionFields(type),
    imageDisplay: null,
    revision: 1,
    position: i,
    updatedAt: Date.now(),
    updatedBy: { userId: 'u2', displayName: 'Bob' },
    ...extra,
  };
}

function view(q: Question, extra: Partial<QuestionView> = {}): QuestionView {
  return {
    id: q.id,
    server: q,
    local: contentOf(q),
    dirty: false,
    saving: false,
    retrying: false,
    error: null,
    conflict: null,
    remoteChangeBy: null,
    updatedBy: null,
    ...extra,
  };
}

const noop = () => undefined;

function inRouter(node: ReactNode, path = '/'): string {
  const router = createMemoryRouter([{ path: '*', element: node }], { initialEntries: [path] });
  return renderToString(
    <AuthProvider>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </AuthProvider>,
  ).replace(/<!-- -->/g, '');
}

/** Render inside router + providers; strips React's text separators so assertions read naturally. */
const render = (node: ReactNode) => inRouter(node);

describe('authoring components render', () => {
  for (const type of ['single', 'multi', 'truefalse', 'poll'] as const) {
    it(`QuestionEditor: ${type}`, () => {
      const q = question(type, 0, { prompt: type === 'poll' ? 'Lunch?' : '', imageKey: 'abcdefghijklmnopqrstuv.png', imageAlt: '' });
      q.options[0] = { ...q.options[0], imageKey: type === 'truefalse' ? null : 'abcdefghijklmnopqrstuw.png', text: type === 'truefalse' ? 'True' : 'Saturn' };
      const html = render(
        <QuestionEditor
          quizId="quiz1"
          view={view(q, { remoteChangeBy: 'Bob', updatedBy: 'Bob', error: type === 'multi' ? 'Some fields are invalid' : null })}
          index={0}
          total={3}
          onEdit={noop}
          onSaveNow={noop}
          onRetry={noop}
          revealIssues
          focusRequest={null}
          others={[{ id: 'u2', name: 'Bob' }]}
        />,
      );
      expect(html).toContain('Question 1');
      expect(html).toContain('Answers');
      expect(html).toContain('Bob changed this question');
      expect(html).toContain('Image description (alt text)');
      expect(html).toContain('Add a short description');
      if (type === 'poll') {
        expect(html).toContain('Polls are never scored');
        expect(html).not.toContain('is correct');
      } else {
        expect(html).toContain('Answer A is correct');
      }
      if (type === 'truefalse') expect(html).toContain('False');
      if (type === 'single') expect(html).toContain('Add the question text');
      if (type === 'multi') expect(html).toContain('This question isn’t saved');
    });
  }

  it('QuestionList with presence, issues and statuses', () => {
    const qs = [question('single', 0, { prompt: 'First' }), question('poll', 1, { imageKey: 'abcdefghijklmnopqrstuv.png' }), question('truefalse', 2)];
    const views = Object.fromEntries(qs.map((q, i) => [q.id, view(q, i === 1 ? { conflict: q } : i === 2 ? { dirty: true } : {})]));
    const html = render(
      <QuestionList
        order={qs.map((q) => q.id)}
        questions={views}
        selectedId={qs[0].id}
        issueCounts={{ [qs[1].id]: 2 }}
        presenceByQuestion={new Map([[qs[0].id, [{ id: 'u2', name: 'Bob' }]]])}
        onSelect={noop}
        onReorder={noop}
        onMove={noop}
        onDuplicate={noop}
        onDelete={noop}
        onAdd={noop}
        adding={false}
        duplicatingId={null}
      />,
    );
    expect(html).toContain('First');
    expect(html).toContain('Untitled question');
    expect(html).toContain('2 to fix');
    expect(html).toContain('Conflict');
    expect(html).toContain('Bob is here');
    expect(html).toContain('Move question 1 up');
    expect(html).toContain('Add question');
    // The type picker sits above the list, outside its scroll area (so its popup is never clipped).
    const scrollArea = html.indexOf('lg:overflow-y-auto');
    expect(scrollArea).toBeGreaterThan(-1);
    expect(html.indexOf('add-question-trigger')).toBeLessThan(scrollArea);
  });

  it('Projector + phone previews', () => {
    const q = question('multi', 0, { prompt: 'Pick primes', explanation: 'Because maths' });
    q.options = q.options.map((o, i) => ({ ...o, text: String(i + 2), isCorrect: i < 2 }));
    const pub = toPublicQuestion(q.id, contentOf(q), 0, 5);
    const html = render(
      <>
        <ProjectorPreview question={pub} reveal={{ correctOptionIds: [q.options[0].id], explanation: 'Because maths', counts: {}, answeredCount: 0, correctCount: 0, partialCount: 0 }} label="Big screen" />
        <PhonePreview question={pub} correctIds={[q.options[0].id]} showCorrect selected={[q.options[1].id]} onSelect={noop} />
      </>,
    );
    expect(html).toContain('Pick primes');
    expect(html).toContain('Because maths');
    expect(html).toContain('Question 1 of 5');
    // Four options: two columns, like on a phone.
    expect(html).not.toContain(PHONE_SINGLE_COLUMN);
  });

  it('phone preview stacks two-option questions in one column, like real phones (not the desktop viewport)', () => {
    const q = question('truefalse', 0, { prompt: 'The sky is blue' });
    const pub = toPublicQuestion(q.id, contentOf(q), 0, 1);
    const html = render(<PhonePreview question={pub} correctIds={[]} showCorrect={false} selected={[]} onSelect={noop} />);
    expect(html).toContain(PHONE_SINGLE_COLUMN);
  });

  it('SaveIndicator, meta header and conflict dialog', () => {
    for (const status of ['saved', 'saving', 'offline', 'conflict', 'error'] as const) {
      const html = render(<SaveIndicator status={status} socket="reconnecting" onRetry={noop} onShowConflict={noop} />);
      expect(html).toContain('Live updates paused');
    }
    const meta: MetaView = { title: '', description: 'd', serverTitle: '', serverDescription: 'd', metaRevision: 1, dirty: false, saving: false, retrying: false, error: null };
    expect(render(<QuizMetaHeader meta={meta} onChange={noop} revealIssues />)).toContain('Give the quiz a title');
    const q = question('single', 0);
    // Dialogs portal to document.body; on the server they render nothing but must not throw.
    render(<ConflictDialog open questionNumber={1} theirs={q} mine={contentOf(q)} onKeepMine={noop} onUseTheirs={noop} onLater={noop} />);
  });

  it('pages render their initial (loading) state inside the router', () => {
    expect(inRouter(<QuizEditorPage />, '/quiz/abc/edit')).toContain('Loading the quiz');
    expect(inRouter(<SharePage />, '/quiz/abc/share')).toContain('Loading');
    expect(inRouter(<PreviewPage />, '/quiz/abc/preview')).toContain('Loading preview');
    expect(inRouter(<InviteRedeemPage />, '/invite/tok')).toContain('Checking your invite');
    expect(inRouter(<NewQuizPage />, '/quiz/new')).toContain('Creating your quiz');
  });
});
