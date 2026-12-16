/**
 * /quiz/:quizId/edit — collaborative quiz editor.
 *
 *   Header: inline title/description · status · Preview · Share (owner) · Publish / Start live game (owner, host)
 *   Left:   question list (drag & drop + Move up/down, add with type picker, duplicate, delete)
 *   Main:   editor for the selected question (?q=<id> keeps the selection across reloads)
 *   Right:  live big-screen preview (wide screens)
 *
 * All syncing (autosave, conflicts, presence, realtime updates) lives in QuizSyncEngine via
 * useQuizSync; this page only renders the snapshot and forwards user intent.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useBlocker, useNavigate, useParams, useSearchParams, type BlockerFunction } from 'react-router';
import type { QuestionType, SessionCreated, ValidationIssue } from '../../../../shared/types.ts';
import { apiPost, errorMessage } from '../../lib/api.ts';
import { useAuth } from '../../lib/auth.tsx';
import { useTheme } from '../../lib/theme.tsx';
import { QUESTION_TYPE_HINTS, QUESTION_TYPE_LABELS } from '../../game-ui/index.ts';
import {
  AppShell,
  AvatarStack,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Dialog,
  EmptyState,
  ErrorState,
  IconArrowLeft,
  IconEye,
  IconLock,
  IconPlay,
  IconShare,
  IconSparkle,
  IconUsers,
  Skeleton,
  SkeletonText,
  useToast,
} from '../../ui/index.ts';
import { canPublish, hostPath, issuesFor, QUESTION_TYPES, quizApi, ROLE_LABELS, toPublicQuestion, type QuestionContent } from './editorModel.ts';
import { describeUnsaved, type UnsavedSummary } from './syncEngine.ts';
import { useQuizSync } from './useQuizSync.ts';
import { ConflictDialog } from './components/ConflictDialog.tsx';
import { ProjectorPreview } from './components/PreviewFrames.tsx';
import { PublishIssuesDialog } from './components/PublishIssuesDialog.tsx';
import { QuestionEditor, type FocusRequest } from './components/QuestionEditor.tsx';
import { QuestionList, type PresencePerson } from './components/QuestionList.tsx';
import { QuestionTypeIcon } from './components/QuestionTypeIcon.tsx';
import { QuizMetaHeader, TITLE_INPUT_ID } from './components/QuizMetaHeader.tsx';
import { SaveIndicator } from './components/SaveIndicator.tsx';
import { UploadTrackerContext } from './uploads.ts';

/** When leaving, wait this long for an image upload to finish before asking. */
const LEAVE_UPLOAD_WAIT_MS = 1500;

interface IssueDialogState {
  message: string;
  issues: ValidationIssue[];
}

export default function QuizEditorPage() {
  const { quizId = '' } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { user } = useAuth();
  const { theme } = useTheme();
  const { engine, snapshot } = useQuizSync(quizId);
  const [searchParams, setSearchParams] = useSearchParams();

  const [adding, setAdding] = useState(false);
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [issueDialog, setIssueDialog] = useState<IssueDialogState | null>(null);
  const [revealIssues, setRevealIssues] = useState(false);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const [deferredConflict, setDeferredConflict] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const lastIndex = useRef(0);

  const order = snapshot?.order ?? [];
  const questions = snapshot?.questions ?? {};
  const quiz = snapshot?.quiz ?? null;
  const meta = snapshot?.meta ?? null;
  const locked = !!snapshot?.accessRevoked;

  // ---------------------------------------------------------------------------
  // Selection (?q=<id>), falling back to the nearest question after deletes.
  // ---------------------------------------------------------------------------
  const param = searchParams.get('q');
  const selectedId = param && questions[param] ? param : (order[Math.min(lastIndex.current, order.length - 1)] ?? null);
  const selectedIndex = selectedId ? order.indexOf(selectedId) : -1;
  const selected = selectedId ? questions[selectedId] : undefined;

  useEffect(() => {
    if (selectedIndex >= 0) lastIndex.current = selectedIndex;
  }, [selectedIndex]);

  const select = useCallback(
    (id: string) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set('q', id);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  // Presence: tell co-editors what we're looking at.
  useEffect(() => {
    engine?.focus(selectedId);
  }, [engine, selectedId]);

  useEffect(() => {
    document.title = `${meta?.title.trim() || 'Untitled quiz'} — Edit — Rally`;
  }, [meta?.title]);

  // ---------------------------------------------------------------------------
  // Derived data
  // ---------------------------------------------------------------------------
  const others = useMemo(() => (snapshot?.presence ?? []).filter((p) => p.userId !== user?.id), [snapshot?.presence, user?.id]);
  const people: PresencePerson[] = useMemo(() => others.map((p) => ({ id: p.userId, name: p.displayName })), [others]);
  const presenceByQuestion = useMemo(() => {
    const map = new Map<string, PresencePerson[]>();
    for (const p of others) {
      if (!p.questionId) continue;
      const list = map.get(p.questionId) ?? [];
      list.push({ id: p.userId, name: p.displayName });
      map.set(p.questionId, list);
    }
    return map;
  }, [others]);

  const issueCounts = useMemo(() => {
    const out: Record<string, number> = {};
    for (const id of order) {
      const v = questions[id];
      if (v) out[id] = issuesFor(id, v.local).length;
    }
    return out;
  }, [order, questions]);

  const numberOf = useCallback((id: string) => {
    const i = order.indexOf(id);
    return i === -1 ? null : i + 1;
  }, [order]);

  // ---------------------------------------------------------------------------
  // Leaving the page with unsaved work: save first, ask only if that fails.
  // ---------------------------------------------------------------------------
  const shouldBlock = useCallback<BlockerFunction>(
    ({ currentLocation, nextLocation }) =>
      currentLocation.pathname !== nextLocation.pathname && !!engine && !engine.getSnapshot().accessRevoked && engine.hasUnsavedChanges(),
    [engine],
  );
  const blocker = useBlocker(shouldBlock);
  const [leaveProblem, setLeaveProblem] = useState<UnsavedSummary | null>(null);

  useEffect(() => {
    if (blocker.state !== 'blocked') {
      setLeaveProblem(null);
      return;
    }
    if (!engine) {
      blocker.proceed();
      return;
    }
    let cancelled = false;
    void engine.flushAll(LEAVE_UPLOAD_WAIT_MS).then((summary) => {
      if (cancelled) return;
      if (summary.ok) blocker.proceed?.();
      else setLeaveProblem(summary);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocker.state, engine]);

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------
  const editQuestion = useCallback((id: string, update: (c: QuestionContent) => QuestionContent) => engine?.editQuestion(id, update), [engine]);

  const addQuestion = useCallback(
    async (type: QuestionType) => {
      if (!engine || adding) return;
      setAdding(true);
      const after = selectedId && selectedIndex < order.length - 1 ? selectedId : null;
      const id = await engine.addQuestion(type, after);
      setAdding(false);
      if (id) {
        select(id);
        setFocusRequest({ questionId: id, field: 'prompt', nonce: Date.now() });
        setAnnouncement(`${QUESTION_TYPE_LABELS[type]} question added.`);
      }
    },
    [engine, adding, selectedId, selectedIndex, order.length, select],
  );

  const duplicateQuestion = useCallback(
    async (id: string) => {
      if (!engine) return;
      setDuplicatingId(id);
      const copy = await engine.duplicateQuestion(id);
      setDuplicatingId(null);
      if (copy) {
        select(copy);
        toast.success('Question duplicated');
      }
    },
    [engine, select, toast],
  );

  const moveQuestion = useCallback(
    (id: string, delta: -1 | 1) => {
      if (!engine) return;
      const from = engine.getSnapshot().order.indexOf(id);
      if (engine.move(id, delta)) setAnnouncement(`Question moved to position ${from + delta + 1} of ${engine.getSnapshot().order.length}.`);
    },
    [engine],
  );

  const reorder = useCallback((ids: string[]) => engine?.reorder(ids), [engine]);
  const askDelete = useCallback((id: string) => setToDelete(id), []);

  async function publish() {
    if (!engine) return;
    setPublishing(true);
    const outcome = await engine.publish();
    setPublishing(false);
    if (outcome.kind === 'published') {
      setRevealIssues(false);
      toast.success(`Published version ${outcome.version}. New live games will use it.`);
    } else if (outcome.kind === 'invalid') {
      setRevealIssues(true);
      setIssueDialog({ message: outcome.message, issues: outcome.issues });
    } else if (outcome.kind === 'unsaved') {
      toast.warning(outcome.message, { title: 'Not published yet' });
    } else {
      toast.error(outcome.message, { title: 'Couldn’t publish' });
    }
  }

  async function startLiveGame() {
    if (!engine) return;
    setStarting(true);
    try {
      const summary = await engine.flushAll();
      if (!summary.ok) {
        toast.warning(describeUnsaved(summary), { title: 'Game not started' });
        return;
      }
      // Decide from the server's current state, never the snapshot: a co-editor's save (or a
      // publish response that raced one) can leave hasUnpublishedChanges stale.
      const info = await engine.refreshPublishState();
      if (!info) {
        toast.error('You no longer have access to this quiz.', { title: 'Game not started' });
        return;
      }
      if (info.status === 'draft' || info.hasUnpublishedChanges) {
        const outcome = await engine.publish();
        if (outcome.kind === 'invalid') {
          setRevealIssues(true);
          setIssueDialog({ message: outcome.message, issues: outcome.issues });
          return;
        }
        if (outcome.kind !== 'published') {
          toast.error(outcome.message, { title: 'Game not started' });
          return;
        }
        toast.info(`Published version ${outcome.version}`);
      }
      // The game keeps the look the host sees right now; every player and the projector follow it.
      const created = await apiPost<SessionCreated>(quizApi(quizId, '/sessions'), { theme });
      navigate(hostPath(created));
    } catch (err) {
      toast.error(errorMessage(err), { title: 'Couldn’t start the game' });
    } finally {
      setStarting(false);
    }
  }

  function jumpToIssue(issue: ValidationIssue) {
    setIssueDialog(null);
    if (issue.questionId && questions[issue.questionId]) {
      select(issue.questionId);
      setFocusRequest({ questionId: issue.questionId, field: issue.field, nonce: Date.now() });
    } else if (issue.field === 'title') {
      requestAnimationFrame(() => document.getElementById(TITLE_INPUT_ID)?.focus());
    } else {
      requestAnimationFrame(() => document.getElementById('add-question-trigger')?.closest('button')?.focus());
    }
  }

  // ---------------------------------------------------------------------------
  // Conflicts
  // ---------------------------------------------------------------------------
  const conflictId = snapshot?.conflictIds[0] ?? null;
  const conflictView = conflictId ? questions[conflictId] : undefined;
  const conflictKey = conflictView?.conflict ? `${conflictView.id}:${conflictView.conflict.revision}` : null;
  const conflictOpen = !!conflictKey && conflictKey !== deferredConflict && !locked;

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------
  if (!snapshot || snapshot.phase === 'loading' || (snapshot.phase === 'ready' && (!quiz || !meta))) {
    return (
      <AppShell width="wide">
        <EditorSkeleton />
      </AppShell>
    );
  }

  if (snapshot.phase === 'error' || !quiz || !meta) {
    const notFound = snapshot.loadError?.notFound;
    return (
      <AppShell>
        {notFound ? (
          <ErrorState
            title="Quiz not found"
            message="It may have been deleted, or you don’t have access to it. Ask the owner for an invite link."
            actions={
              <Button to="/dashboard" variant="primary">
                Go to my quizzes
              </Button>
            }
          />
        ) : (
          <ErrorState title="Couldn’t open this quiz" message={snapshot.loadError?.message ?? 'Something went wrong.'} onRetry={() => engine?.reload()} />
        )}
      </AppShell>
    );
  }

  const owner = quiz.role === 'owner';
  const publisher = canPublish(quiz.role);
  const needsPublish = quiz.status === 'draft' || quiz.hasUnpublishedChanges || snapshot.saveStatus !== 'saved';
  const previewPath = `/quiz/${encodeURIComponent(quizId)}/preview${selectedIndex >= 0 ? `?n=${selectedIndex + 1}` : ''}`;
  const previewQuestion = selected ? toPublicQuestion(selected.id, selected.local, selectedIndex, order.length) : null;

  return (
    <AppShell
      width="wide"
      headerSlot={
        <>
          <SaveIndicator
            status={snapshot.saveStatus}
            socket={snapshot.socket}
            onRetry={() => {
              engine?.retryAllNow();
              for (const id of order) if (questions[id]?.error) engine?.retryQuestion(id);
              if (meta.error) engine?.retryMeta();
            }}
            onShowConflict={() => setDeferredConflict(null)}
          />
          <AvatarStack people={people} label="Editing now" className="hidden sm:flex" />
        </>
      }
    >
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>

      {/* Quiz header */}
      <div className="mb-8 flex flex-col gap-3">
        <Link to="/dashboard" className="inline-flex w-fit items-center gap-1.5 rounded-sm text-sm font-semibold text-ink-muted hover:text-ink">
          <IconArrowLeft size={16} /> My quizzes
        </Link>
        <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
          <QuizMetaHeader meta={meta} onChange={(patch) => engine?.editMeta(patch)} revealIssues={revealIssues} disabled={locked} />
          <div className="flex shrink-0 flex-col gap-3 xl:items-end xl:pt-2">
            <div className="flex flex-wrap items-center gap-2">
              {quiz.status === 'draft' ? (
                <Badge tone="neutral" dot>
                  Draft
                </Badge>
              ) : quiz.hasUnpublishedChanges ? (
                <Badge tone="warning" dot title={`Live games use version ${quiz.publishedVersion}`}>
                  Unpublished changes
                </Badge>
              ) : (
                <Badge tone="success" dot>
                  Published · v{quiz.publishedVersion}
                </Badge>
              )}
              {!owner ? (
                <Badge tone="outline" title={`Owned by ${quiz.ownerName}`}>
                  {ROLE_LABELS[quiz.role]}
                </Badge>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button to={previewPath} variant="ghost" icon={<IconEye size={18} />}>
                Preview
              </Button>
              {owner ? (
                <Button to={`/quiz/${encodeURIComponent(quizId)}/share`} variant="ghost" icon={<IconShare size={18} />}>
                  Share
                </Button>
              ) : (
                <Button to={`/quiz/${encodeURIComponent(quizId)}/share`} variant="ghost" icon={<IconUsers size={18} />}>
                  People
                </Button>
              )}
              {publisher ? (
                <>
                  <Button onClick={publish} loading={publishing} loadingText="Publishing…" disabled={locked || starting || !needsPublish}>
                    {quiz.status === 'draft' ? 'Publish' : needsPublish ? 'Publish changes' : 'Published'}
                  </Button>
                  <Button
                    variant="primary"
                    icon={<IconPlay size={18} />}
                    onClick={startLiveGame}
                    loading={starting}
                    loadingText={needsPublish ? 'Publishing…' : 'Starting…'}
                    disabled={locked || publishing || order.length === 0}
                  >
                    Start live game
                  </Button>
                </>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {/* Workspace */}
      <div className="grid items-start gap-6 lg:grid-cols-[19rem_minmax(0,1fr)] min-[1400px]:grid-cols-[19rem_minmax(0,1fr)_23rem]">
        {/* The rail caps its height on wide screens; QuestionList scrolls just the list inside it. */}
        <div className="lg:sticky lg:top-20 lg:flex lg:max-h-[calc(100dvh-6rem)] lg:flex-col">
          <QuestionList
            order={order}
            questions={questions}
            selectedId={selectedId}
            issueCounts={issueCounts}
            presenceByQuestion={presenceByQuestion}
            onSelect={select}
            onReorder={reorder}
            onMove={moveQuestion}
            onDuplicate={duplicateQuestion}
            onDelete={askDelete}
            onAdd={addQuestion}
            adding={adding}
            duplicatingId={duplicatingId}
            disabled={locked}
          />
        </div>

        <div className="min-w-0">
          {selected ? (
            <Card padding="lg">
              <UploadTrackerContext.Provider value={engine?.beginUpload ?? null}>
                <QuestionEditor
                  key={selected.id}
                  quizId={quizId}
                  view={selected}
                  index={selectedIndex}
                  total={order.length}
                  onEdit={editQuestion}
                  onSaveNow={(id) => void engine?.flushQuestion(id)}
                  onRetry={(id) => engine?.retryQuestion(id)}
                  revealIssues={revealIssues}
                  focusRequest={focusRequest}
                  others={presenceByQuestion.get(selected.id) ?? []}
                  disabled={locked}
                />
              </UploadTrackerContext.Provider>
            </Card>
          ) : (
            <EmptyState
              icon={<IconSparkle size={36} />}
              title="Add your first question"
              description="Pick a type to start. You can change it later, and teammates you invite can help write."
              action={
                <div className="grid w-full max-w-xl gap-3 sm:grid-cols-2">
                  {QUESTION_TYPES.map((type) => (
                    <button
                      key={type}
                      type="button"
                      disabled={adding || locked}
                      onClick={() => void addQuestion(type)}
                      className="flex min-h-16 items-center gap-3 rounded-tile border-2 border-line bg-surface px-4 py-3 text-left transition-colors hover:border-ink disabled:opacity-55"
                    >
                      <QuestionTypeIcon type={type} size={24} className="shrink-0 text-ink" />
                      <span className="flex flex-col">
                        <span className="font-semibold text-ink">{QUESTION_TYPE_LABELS[type]}</span>
                        <span className="text-sm text-ink-muted">{QUESTION_TYPE_HINTS[type]}</span>
                      </span>
                    </button>
                  ))}
                </div>
              }
            />
          )}
        </div>

        {previewQuestion ? (
          <div className="hidden min-[1400px]:block min-[1400px]:sticky min-[1400px]:top-20">
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-ink-muted">Big-screen preview</h2>
                <Button to={previewPath} size="sm" variant="ghost" icon={<IconEye size={16} />}>
                  Full preview
                </Button>
              </div>
              <ProjectorPreview question={previewQuestion} ariaHidden />
              <p className="text-xs text-ink-subtle">Updates as you type. Players answer on their phones; the correct answer appears only after time is up.</p>
            </div>
          </div>
        ) : null}
      </div>

      {/* Dialogs */}
      <ConfirmDialog
        open={toDelete !== null}
        title={toDelete ? `Delete question ${numberOf(toDelete) ?? ''}?` : 'Delete question?'}
        message="It’s removed for everyone editing this quiz. Games you already ran keep their copy."
        confirmLabel="Delete question"
        tone="danger"
        onConfirm={async () => {
          if (!engine || !toDelete) return;
          const n = numberOf(toDelete);
          await engine.deleteQuestion(toDelete);
          setAnnouncement(n ? `Question ${n} deleted.` : 'Question deleted.');
        }}
        onClose={() => setToDelete(null)}
      />

      <PublishIssuesDialog
        open={issueDialog !== null}
        message={issueDialog?.message ?? ''}
        issues={issueDialog?.issues ?? []}
        numberOf={numberOf}
        onJump={jumpToIssue}
        onClose={() => setIssueDialog(null)}
      />

      <ConflictDialog
        open={conflictOpen}
        questionNumber={conflictId ? (numberOf(conflictId) ?? 0) : 0}
        theirs={conflictView?.conflict ?? null}
        mine={conflictView?.local ?? null}
        onKeepMine={() => conflictId && engine?.resolveConflict(conflictId, 'mine')}
        onUseTheirs={() => conflictId && engine?.resolveConflict(conflictId, 'theirs')}
        onLater={() => setDeferredConflict(conflictKey)}
      />

      <Dialog
        open={locked}
        onClose={() => undefined}
        dismissible={false}
        role="alertdialog"
        title="You no longer have access to this quiz"
        description="The owner removed you, or the quiz was deleted. Changes that weren’t saved yet can’t be kept."
        footer={
          <Button variant="primary" onClick={() => navigate('/dashboard', { replace: true })}>
            Go to my quizzes
          </Button>
        }
      >
        <p className="flex items-center gap-2 text-[0.9375rem] text-ink-muted">
          <IconLock size={18} /> Ask the owner for a new invite if this was a mistake.
        </p>
      </Dialog>

      <Dialog
        open={blocker.state === 'blocked' && leaveProblem !== null}
        onClose={() => blocker.reset?.()}
        role="alertdialog"
        title="Leave with unsaved changes?"
        description={leaveProblem ? describeUnsaved(leaveProblem) : undefined}
        footer={
          <>
            <Button variant="ghost" onClick={() => blocker.proceed?.()}>
              Leave anyway
            </Button>
            <Button variant="primary" onClick={() => blocker.reset?.()}>
              Stay on this page
            </Button>
          </>
        }
      />
    </AppShell>
  );
}

function EditorSkeleton() {
  return (
    <div aria-busy="true">
      <p role="status" className="sr-only">
        Loading the quiz…
      </p>
      <div className="mb-8 flex flex-col gap-3">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-12 w-2/3 max-w-xl" />
        <Skeleton className="h-5 w-1/2 max-w-md" />
      </div>
      <div className="grid gap-6 lg:grid-cols-[19rem_minmax(0,1fr)]">
        <div className="flex flex-col gap-2">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-20 rounded-tile" />
          ))}
        </div>
        <Card padding="lg" className="flex flex-col gap-5">
          <Skeleton className="h-8 w-48" />
          <div className="grid gap-4 sm:grid-cols-3">
            <Skeleton className="h-12 rounded-control" />
            <Skeleton className="h-12 rounded-control" />
            <Skeleton className="h-12 rounded-control" />
          </div>
          <Skeleton className="h-24 rounded-control" />
          <SkeletonText lines={4} />
        </Card>
      </div>
    </div>
  );
}
