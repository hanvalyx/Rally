/**
 * /quiz/:quizId/preview — step through the current draft as players will see it.
 *   Projector view (QuestionStage on a scaled 16:9 stage) and phone view (PhoneAnswerButton grid)
 *   side by side, stacked on small screens. "Show correct answer" switches both to the reveal look.
 *   ←/→ step between questions; ?n=<number> selects a question (the editor links here with it).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import type { QuizDraft, RevealInfo } from '../../../../shared/types.ts';
import { ApiError, apiGet, errorMessage } from '../../lib/api.ts';
import {
  AppShell,
  Badge,
  Button,
  Card,
  cx,
  EmptyState,
  ErrorState,
  IconArrowLeft,
  IconChevronLeft,
  IconChevronRight,
  IconEdit,
  IconRefresh,
  Skeleton,
  Switch,
  useToast,
} from '../../ui/index.ts';
import { contentOf, correctOptionIds, issuesFor, quizApi, toPublicQuestion } from './editorModel.ts';
import { PhonePreview, ProjectorPreview } from './components/PreviewFrames.tsx';

type Load = { status: 'loading' } | { status: 'error'; message: string; notFound: boolean } | { status: 'ready'; quiz: QuizDraft };

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

export default function PreviewPage() {
  const { quizId = '' } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const toast = useToast();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [showCorrect, setShowCorrect] = useState(false);
  const [picks, setPicks] = useState<Record<string, string[]>>({});

  const fetchDraft = useCallback(
    async (mode: 'initial' | 'refresh') => {
      if (mode === 'initial') setLoad({ status: 'loading' });
      else setRefreshing(true);
      try {
        const { quiz } = await apiGet<{ quiz: QuizDraft }>(quizApi(quizId));
        setLoad({ status: 'ready', quiz });
      } catch (err) {
        const notFound = err instanceof ApiError && (err.status === 404 || err.status === 403);
        // Keep showing the last good draft when a refresh fails for a transient reason.
        if (mode === 'initial' || notFound) setLoad({ status: 'error', message: errorMessage(err), notFound });
        else toast.error(errorMessage(err), { title: 'Couldn’t refresh the preview' });
      } finally {
        setRefreshing(false);
      }
    },
    [quizId, toast],
  );

  useEffect(() => {
    void fetchDraft('initial');
  }, [fetchDraft]);

  const quiz = load.status === 'ready' ? load.quiz : null;
  const total = quiz?.questions.length ?? 0;
  const requested = Number(searchParams.get('n'));
  const index = total === 0 ? 0 : Math.min(total - 1, Math.max(0, Number.isFinite(requested) && requested >= 1 ? requested - 1 : 0));
  const current = quiz?.questions[index] ?? null;

  useEffect(() => {
    document.title = `Preview: ${quiz?.title.trim() || 'Untitled quiz'} — Rally`;
  }, [quiz?.title]);

  const goTo = useCallback(
    (i: number) => {
      if (total === 0) return;
      const next = Math.min(total - 1, Math.max(0, i));
      setSearchParams(
        (prev) => {
          const p = new URLSearchParams(prev);
          p.set('n', String(next + 1));
          return p;
        },
        { replace: true },
      );
    },
    [total, setSearchParams],
  );

  // ←/→ step through questions (ignored while typing or with modifiers).
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || isTypingTarget(e.target)) return;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        goTo(index + 1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goTo(index - 1);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goTo, index]);

  const view = useMemo(() => {
    if (!current) return null;
    const content = contentOf(current);
    const pub = toPublicQuestion(current.id, content, index, total, 'Untitled question');
    const correct = correctOptionIds(content);
    const reveal: RevealInfo | null = showCorrect
      ? { correctOptionIds: correct, explanation: content.explanation, counts: {}, answeredCount: 0, correctCount: 0, partialCount: 0 }
      : null;
    return { pub, correct, reveal, issues: issuesFor(current.id, content).length };
  }, [current, index, total, showCorrect]);

  const editPath = `/quiz/${encodeURIComponent(quizId)}/edit${current ? `?q=${encodeURIComponent(current.id)}` : ''}`;

  function togglePick(optionId: string) {
    if (!current) return;
    setPicks((p) => {
      const mine = p[current.id] ?? [];
      const next = current.type === 'multi' ? (mine.includes(optionId) ? mine.filter((x) => x !== optionId) : [...mine, optionId]) : [optionId];
      return { ...p, [current.id]: next };
    });
  }

  // ---------------------------------------------------------------------------
  // States
  // ---------------------------------------------------------------------------
  if (load.status === 'loading') {
    return (
      <AppShell width="wide">
        <div aria-busy="true" className="flex flex-col gap-6">
          <p role="status" className="sr-only">
            Loading preview…
          </p>
          <Skeleton className="h-10 w-1/2 max-w-md" />
          <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
            <Skeleton className="aspect-video w-full rounded-card" />
            <Skeleton className="mx-auto aspect-[9/18.5] w-full max-w-[20rem] rounded-[2.75rem]" />
          </div>
        </div>
      </AppShell>
    );
  }

  if (load.status === 'error') {
    return (
      <AppShell>
        {load.notFound ? (
          <ErrorState
            title="Quiz not found"
            message="It may have been deleted, or you don’t have access to it."
            actions={
              <Button to="/dashboard" variant="primary">
                Go to my quizzes
              </Button>
            }
          />
        ) : (
          <ErrorState title="Couldn’t load the preview" message={load.message} onRetry={() => void fetchDraft('initial')} />
        )}
      </AppShell>
    );
  }

  const title = load.quiz.title.trim() || 'Untitled quiz';

  return (
    <AppShell width="wide">
      <div className="mb-6 flex flex-col gap-3">
        <Link to={editPath} className="inline-flex w-fit items-center gap-1.5 rounded-sm text-sm font-semibold text-ink-muted hover:text-ink">
          <IconArrowLeft size={16} /> Back to editing
        </Link>
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="break-words text-[2rem] font-bold leading-tight">Preview: {title}</h1>
            <p className="text-[0.9375rem] text-ink-muted">
              This is the current draft{load.quiz.hasUnpublishedChanges || load.quiz.status === 'draft' ? ', including changes that aren’t published yet' : ''}.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="ghost" icon={<IconRefresh size={18} />} onClick={() => void fetchDraft('refresh')} loading={refreshing} loadingText="Refreshing…">
              Refresh
            </Button>
            <Button to={editPath} icon={<IconEdit size={18} />}>
              Edit this question
            </Button>
          </div>
        </div>
      </div>

      {total === 0 || !view ? (
        <EmptyState
          title="Nothing to preview yet"
          description="Add a question in the editor and come back to see it the way players will."
          action={
            <Button to={`/quiz/${encodeURIComponent(quizId)}/edit`} variant="primary" icon={<IconEdit size={18} />}>
              Open the editor
            </Button>
          }
        />
      ) : (
        <>
          {/* Controls */}
          <Card padding="sm" className="mb-6 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                icon={<IconChevronLeft size={18} />}
                onClick={() => goTo(index - 1)}
                disabled={index === 0}
                aria-keyshortcuts="ArrowLeft"
              >
                Previous
              </Button>
              <p className="min-w-32 text-center font-semibold" aria-live="polite">
                Question {index + 1} of {total}
              </p>
              <Button
                size="sm"
                iconRight={<IconChevronRight size={18} />}
                onClick={() => goTo(index + 1)}
                disabled={index === total - 1}
                aria-keyshortcuts="ArrowRight"
              >
                Next
              </Button>
              {view.issues > 0 ? (
                <Badge tone="warning" className="ml-1">
                  {view.issues} to fix
                </Badge>
              ) : null}
            </div>
            <Switch
              checked={showCorrect}
              onChange={setShowCorrect}
              label="Show correct answer"
              description={load.quiz.questions[index]?.type === 'poll' ? 'Polls have no correct answer.' : 'Like the reveal after time runs out.'}
              labelPosition="end"
            />
          </Card>

          <nav aria-label="Jump to question" className="mb-6 overflow-x-auto pb-1">
            <ol className="flex gap-1.5">
              {load.quiz.questions.map((q, i) => (
                <li key={q.id}>
                  <button
                    type="button"
                    onClick={() => goTo(i)}
                    aria-current={i === index ? 'step' : undefined}
                    aria-label={`Question ${i + 1}${q.prompt.trim() ? `: ${q.prompt.trim()}` : ''}`}
                    className={cx(
                      'scoreboard inline-flex h-10 min-w-10 items-center justify-center rounded-control border-2 px-2 text-lg leading-none transition-colors',
                      i === index ? 'border-ink bg-ink text-white' : 'border-line bg-surface text-ink hover:border-ink',
                    )}
                  >
                    {i + 1}
                  </button>
                </li>
              ))}
            </ol>
          </nav>

          <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
            <section aria-labelledby="projector-heading" className="flex min-w-0 flex-col gap-3">
              <h2 id="projector-heading" className="text-lg font-bold">
                Big screen
              </h2>
              <ProjectorPreview question={view.pub} reveal={view.reveal} label={`Big screen view of question ${index + 1}`} />
              <p className="text-sm text-ink-muted">Shown on the projector or shared screen. The timer starts when you open the question in a live game.</p>
            </section>
            <section aria-labelledby="phone-heading" className="flex flex-col gap-3">
              <h2 id="phone-heading" className="text-lg font-bold">
                Player’s phone
              </h2>
              <PhonePreview
                question={view.pub}
                correctIds={view.correct}
                showCorrect={showCorrect}
                selected={picks[view.pub.id] ?? []}
                onSelect={togglePick}
              />
              <p className="text-center text-sm text-ink-muted">Tap answers to try it out — nothing is recorded.</p>
            </section>
          </div>
          <p className="mt-6 text-sm text-ink-subtle">Tip: use the ← and → keys to move between questions.</p>
        </>
      )}
    </AppShell>
  );
}
