/**
 * Dashboard: the signed-in user's quizzes (owned + collaborating) and their hosted games.
 *   GET    /api/quizzes                 → quiz cards
 *   POST   /api/quizzes/:id/duplicate   → new card at the top
 *   DELETE /api/quizzes/:id             → owner only, confirmed
 *   GET    /api/quizzes/:id             → fresh publish state right before launching (never the card's)
 *   POST   /api/quizzes/:id/publish     → before launching when draft / unpublished changes (422 → issues)
 *   POST   /api/quizzes/:id/sessions    → navigate to the host control URL
 *   GET    /api/sessions                → live + recent games
 * Header: "Christmas cast" opens /cast (the host's two photo-faced characters, pages/cast/CastPage.tsx).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import type { QuizDraft, QuizRole, QuizSummary, SessionCreated, SessionListItem, SessionStatus, ValidationIssue } from '../../../shared/types.ts';
import { ApiError, apiDelete, apiGet, apiPost, errorMessage } from '../lib/api.ts';
import { useTheme } from '../lib/theme.tsx';
import { AppShell, PageHeader } from '../ui/AppShell.tsx';
import { Badge } from '../ui/Badge.tsx';
import { Button } from '../ui/Button.tsx';
import { Card } from '../ui/Card.tsx';
import { ConfirmDialog, Dialog } from '../ui/Dialog.tsx';
import { Menu, type MenuItem } from '../ui/Menu.tsx';
import { Skeleton, SkeletonText } from '../ui/Skeleton.tsx';
import { EmptyState, ErrorState } from '../ui/states.tsx';
import { useToast } from '../ui/Toast.tsx';
import { formatPin, formatRelativeTime, pluralize } from '../ui/format.ts';
import {
  IconDuplicate,
  IconEdit,
  IconEye,
  IconPlay,
  IconPlus,
  IconShare,
  IconTrash,
  IconUsers,
  IconAlert,
  IconChevronRight,
} from '../ui/icons.tsx';
import { OPTION_STYLES } from '../game-ui/options.ts';
import { publishIfNeeded } from './editor/liveGame.ts';
import { IconCastHat } from './cast/CastIcons.tsx';

type Load<T> = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; data: T };

interface PublishProblem {
  quiz: QuizSummary;
  message: string;
  issues: ValidationIssue[];
  /** questionId → 1-based question number (best effort). */
  numbers: Record<string, number>;
}

const ROLE_LABEL: Record<QuizRole, string> = { owner: 'Owner', host: 'Host', editor: 'Editor' };
const canLaunch = (role: QuizRole) => role === 'owner' || role === 'host';

function extractIssues(details: unknown): ValidationIssue[] {
  const raw = (details as { issues?: unknown } | null | undefined)?.issues;
  return Array.isArray(raw) ? (raw.filter((i) => i && typeof i === 'object' && 'message' in i) as ValidationIssue[]) : [];
}

function summaryFromDraft(q: QuizDraft): QuizSummary {
  return {
    id: q.id,
    title: q.title,
    description: q.description,
    role: q.role,
    status: q.status,
    hasUnpublishedChanges: q.hasUnpublishedChanges,
    publishedVersion: q.publishedVersion,
    questionCount: q.questions.length,
    ownerName: q.ownerName,
    updatedAt: q.updatedAt,
    createdAt: q.updatedAt,
  };
}

function hostPath(created: SessionCreated): string {
  try {
    return new URL(created.hostUrl, window.location.origin).pathname;
  } catch {
    return `/host/session/${encodeURIComponent(created.sessionId)}`;
  }
}

export default function DashboardPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const { theme } = useTheme();
  const [quizzes, setQuizzes] = useState<Load<QuizSummary[]>>({ status: 'loading' });
  const [sessions, setSessions] = useState<Load<SessionListItem[]>>({ status: 'loading' });
  const [launchingId, setLaunchingId] = useState<string | null>(null);
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<QuizSummary | null>(null);
  const [problem, setProblem] = useState<PublishProblem | null>(null);

  const loadQuizzes = useCallback(async () => {
    setQuizzes({ status: 'loading' });
    try {
      const res = await apiGet<{ quizzes: QuizSummary[] }>('/api/quizzes');
      setQuizzes({ status: 'ready', data: res.quizzes });
    } catch (err) {
      setQuizzes({ status: 'error', message: errorMessage(err) });
    }
  }, []);

  const loadSessions = useCallback(async () => {
    setSessions({ status: 'loading' });
    try {
      const res = await apiGet<{ sessions: SessionListItem[] }>('/api/sessions');
      setSessions({ status: 'ready', data: [...res.sessions].sort((a, b) => b.createdAt - a.createdAt) });
    } catch (err) {
      setSessions({ status: 'error', message: errorMessage(err) });
    }
  }, []);

  useEffect(() => {
    document.title = 'My quizzes — Rally';
    void loadQuizzes();
    void loadSessions();
  }, [loadQuizzes, loadSessions]);

  // Coming back to the tab: quietly refresh the cards (no skeleton) so badges such as
  // "Unpublished changes" reflect co-editors' work done meanwhile.
  const lastRefresh = useRef(0);
  useEffect(() => {
    async function refresh() {
      if (document.visibilityState !== 'visible' || Date.now() - lastRefresh.current < 2000) return;
      lastRefresh.current = Date.now();
      try {
        const res = await apiGet<{ quizzes: QuizSummary[] }>('/api/quizzes');
        setQuizzes({ status: 'ready', data: res.quizzes });
      } catch {
        /* keep what's on screen */
      }
    }
    const onReturn = () => void refresh();
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, []);

  // -------------------------------------------------------------------------
  // Actions
  // -------------------------------------------------------------------------

  async function startLiveGame(quiz: QuizSummary) {
    setLaunchingId(quiz.id);
    try {
      // Decide from the server's state right now, not this card: the list may predate a
      // co-editor's latest save, and launching on it would run an outdated version.
      const { quiz: fresh, published } = await publishIfNeeded(quiz.id);
      let card: QuizSummary = { ...summaryFromDraft(fresh), createdAt: quiz.createdAt };
      if (published) {
        toast.info(`Published version ${published.version} of “${fresh.title || 'Untitled quiz'}”`);
        card = { ...card, status: 'published', publishedVersion: published.version, hasUnpublishedChanges: false };
      }
      // Reflect the fresh status right away in case launching fails below.
      setQuizzes((s) => (s.status === 'ready' ? { status: 'ready', data: s.data.map((q) => (q.id === quiz.id ? card : q)) } : s));
      // The game keeps the look the host sees right now; every player and the projector follow it.
      const created = await apiPost<SessionCreated>(`/api/quizzes/${encodeURIComponent(quiz.id)}/sessions`, { theme });
      navigate(hostPath(created));
    } catch (err) {
      setLaunchingId(null);
      if (err instanceof ApiError && err.status === 422) {
        const issues = extractIssues(err.details);
        const numbers: Record<string, number> = {};
        if (issues.some((i) => i.questionId)) {
          // Best effort: map question ids to their numbers so the list is actionable.
          try {
            const res = await apiGet<{ quiz: QuizDraft }>(`/api/quizzes/${encodeURIComponent(quiz.id)}`);
            res.quiz.questions.forEach((q, idx) => (numbers[q.id] = idx + 1));
          } catch {
            /* keep generic labels */
          }
        }
        setProblem({ quiz, message: err.message, issues, numbers });
      } else {
        toast.error(errorMessage(err), { title: 'Couldn’t start the game' });
      }
    }
  }

  async function duplicate(quiz: QuizSummary) {
    setDuplicatingId(quiz.id);
    try {
      const res = await apiPost<{ quiz: QuizDraft }>(`/api/quizzes/${encodeURIComponent(quiz.id)}/duplicate`);
      const copy = summaryFromDraft(res.quiz);
      setQuizzes((s) => (s.status === 'ready' ? { status: 'ready', data: [copy, ...s.data] } : s));
      toast.success(`Created “${copy.title}”`, {
        action: { label: 'Edit the copy', onClick: () => navigate(`/quiz/${copy.id}/edit`) },
      });
    } catch (err) {
      toast.error(errorMessage(err), { title: 'Couldn’t duplicate the quiz' });
    } finally {
      setDuplicatingId(null);
    }
  }

  async function confirmDelete() {
    if (!toDelete) return;
    const target = toDelete;
    await apiDelete(`/api/quizzes/${encodeURIComponent(target.id)}`);
    setQuizzes((s) => (s.status === 'ready' ? { status: 'ready', data: s.data.filter((q) => q.id !== target.id) } : s));
    toast.success(`Deleted “${target.title}”`);
  }

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  const live = sessions.status === 'ready' ? sessions.data.filter((s) => s.status === 'active') : [];
  const recent = sessions.status === 'ready' ? sessions.data.filter((s) => s.status !== 'active').slice(0, 8) : [];
  // The empty state carries its own "Create quiz" button; otherwise it lives in the header.
  const showHeaderCreate = !(quizzes.status === 'ready' && quizzes.data.length === 0);

  return (
    <AppShell>
      <PageHeader
        title="My quizzes"
        description="Quizzes you own or help write. Start a live game from any quiz you can host."
        actions={
          <>
            {/* The host's Christmas cast (photo-faced characters on the join screen + lobby): /cast. */}
            <Button to="/cast" variant="secondary" icon={<IconCastHat size={20} />}>
              Christmas cast
            </Button>
            {showHeaderCreate ? (
              <Button to="/quiz/new" variant="primary" icon={<IconPlus size={20} />}>
                Create quiz
              </Button>
            ) : null}
          </>
        }
      />

      {live.length > 0 ? <LiveNow sessions={live} /> : null}

      <section aria-labelledby="quizzes-heading" className="mb-14">
        <h2 id="quizzes-heading" className="sr-only">
          Quizzes
        </h2>
        {quizzes.status === 'loading' ? (
          <div aria-busy="true">
            <p role="status" className="sr-only">
              Loading your quizzes…
            </p>
            <ul className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
              {Array.from({ length: 3 }, (_, i) => (
                <li key={i}>
                  <Card className="flex h-full flex-col gap-4">
                    <Skeleton className="h-6 w-28 rounded-full" />
                    <Skeleton className="h-7 w-3/4" />
                    <SkeletonText lines={2} />
                    <div className="mt-4 flex gap-3">
                      <Skeleton className="h-12 w-40 rounded-control" />
                      <Skeleton className="h-12 w-24 rounded-control" />
                    </div>
                  </Card>
                </li>
              ))}
            </ul>
          </div>
        ) : quizzes.status === 'error' ? (
          <ErrorState title="Couldn’t load your quizzes" message={quizzes.message} onRetry={loadQuizzes} />
        ) : quizzes.data.length === 0 ? (
          <EmptyState
            icon={<ShapeCluster />}
            title="Create your first quiz"
            description="Add questions, invite teammates to help write them, then host it live while everyone answers on their phones."
            action={
              <Button to="/quiz/new" variant="primary" size="lg" icon={<IconPlus size={20} />}>
                Create quiz
              </Button>
            }
          />
        ) : (
          <ul className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
            {quizzes.data.map((q) => (
              <li key={q.id}>
                <QuizCard
                  quiz={q}
                  launching={launchingId === q.id}
                  launchDisabled={launchingId !== null && launchingId !== q.id}
                  duplicating={duplicatingId === q.id}
                  onStart={() => startLiveGame(q)}
                  onDuplicate={() => duplicate(q)}
                  onDelete={() => setToDelete(q)}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="recent-heading">
        <div className="mb-4 flex items-end justify-between gap-4">
          <h2 id="recent-heading" className="text-2xl font-bold">
            Recent games
          </h2>
        </div>
        {sessions.status === 'loading' ? (
          <Card padding="none" aria-busy="true">
            <p role="status" className="sr-only">
              Loading your games…
            </p>
            <ul className="divide-y divide-line">
              {Array.from({ length: 3 }, (_, i) => (
                <li key={i} className="flex items-center gap-4 px-5 py-4">
                  <div className="flex flex-1 flex-col gap-2">
                    <Skeleton className="h-5 w-1/2" />
                    <Skeleton className="h-4 w-1/3" />
                  </div>
                  <Skeleton className="h-10 w-28 rounded-control" />
                </li>
              ))}
            </ul>
          </Card>
        ) : sessions.status === 'error' ? (
          <ErrorState variant="inline" title="Couldn’t load your games" message={sessions.message} onRetry={loadSessions} />
        ) : recent.length === 0 ? (
          <p className="rounded-card border-2 border-dashed border-line-strong px-5 py-6 text-[0.9375rem] text-ink-muted">
            Games you host show up here, with links to their results.
          </p>
        ) : (
          <Card padding="none">
            <ul className="divide-y divide-line">
              {recent.map((s) => (
                <SessionRow key={s.sessionId} session={s} />
              ))}
            </ul>
          </Card>
        )}
      </section>

      <ConfirmDialog
        open={toDelete !== null}
        title={toDelete ? `Delete “${toDelete.title}”?` : 'Delete quiz?'}
        message="Collaborators lose access straight away. Results from games you already ran stay available."
        confirmLabel="Delete quiz"
        tone="danger"
        onConfirm={confirmDelete}
        onClose={() => setToDelete(null)}
      />

      <PublishIssuesDialog problem={problem} onClose={() => setProblem(null)} />
    </AppShell>
  );
}

// ---------------------------------------------------------------------------
// Quiz card
// ---------------------------------------------------------------------------

interface QuizCardProps {
  quiz: QuizSummary;
  launching: boolean;
  launchDisabled: boolean;
  duplicating: boolean;
  onStart: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

function QuizCard({ quiz, launching, launchDisabled, duplicating, onStart, onDuplicate, onDelete }: QuizCardProps) {
  const owner = quiz.role === 'owner';
  const titleId = `quiz-${quiz.id}-title`;
  const items: MenuItem[] = [
    { label: 'Preview', icon: <IconEye size={18} />, to: `/quiz/${quiz.id}/preview` },
    ...(owner ? [{ label: 'Share and invite', icon: <IconShare size={18} />, to: `/quiz/${quiz.id}/share` }] : []),
    { label: duplicating ? 'Duplicating…' : 'Duplicate', icon: <IconDuplicate size={18} />, onSelect: onDuplicate, disabled: duplicating },
    ...(owner
      ? ([{ separator: true }, { label: 'Delete', icon: <IconTrash size={18} />, onSelect: onDelete, danger: true }] as MenuItem[])
      : []),
  ];

  return (
    <Card as="article" aria-labelledby={titleId} className="flex h-full flex-col gap-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadges quiz={quiz} />
          <Badge tone="outline">{ROLE_LABEL[quiz.role]}</Badge>
        </div>
        <Menu label={`More actions for ${quiz.title || 'Untitled quiz'}`} items={items} className="-mr-2 -mt-2" />
      </div>

      <div className="flex min-w-0 flex-col gap-1.5">
        <h3 id={titleId} className="text-[1.375rem] font-bold leading-snug">
          <Link to={`/quiz/${quiz.id}/edit`} className="rounded-sm break-words hover:underline hover:decoration-2 hover:underline-offset-4">
            {quiz.title || 'Untitled quiz'}
          </Link>
        </h3>
        {quiz.description ? <p className="line-clamp-2 text-[0.9375rem] text-ink-muted">{quiz.description}</p> : null}
      </div>

      <dl className="mt-auto grid grid-cols-2 gap-3 border-t border-line pt-4 text-sm">
        <div className="flex flex-col gap-0.5">
          <dt className="text-ink-subtle">Questions</dt>
          <dd className="scoreboard text-2xl leading-none text-ink">{quiz.questionCount}</dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-ink-subtle">Last edited</dt>
          <dd className="font-semibold text-ink">
            <time dateTime={new Date(quiz.updatedAt).toISOString()}>{formatRelativeTime(quiz.updatedAt)}</time>
          </dd>
        </div>
        {!owner ? (
          <div className="col-span-2 flex flex-col gap-0.5">
            <dt className="text-ink-subtle">Owner</dt>
            <dd className="font-semibold text-ink">{quiz.ownerName}</dd>
          </div>
        ) : null}
      </dl>

      <div className="flex flex-wrap gap-3">
        {canLaunch(quiz.role) ? (
          <Button
            variant="primary"
            icon={<IconPlay size={18} />}
            onClick={onStart}
            loading={launching}
            loadingText={quiz.status === 'draft' || quiz.hasUnpublishedChanges ? 'Publishing…' : 'Starting…'}
            disabled={launchDisabled}
            aria-describedby={quiz.status === 'draft' || quiz.hasUnpublishedChanges ? `${quiz.id}-publish-note` : undefined}
          >
            Start live game
          </Button>
        ) : null}
        <Button to={`/quiz/${quiz.id}/edit`} variant="secondary" icon={<IconEdit size={18} />}>
          Edit
        </Button>
      </div>
      {canLaunch(quiz.role) && (quiz.status === 'draft' || quiz.hasUnpublishedChanges) ? (
        <p id={`${quiz.id}-publish-note`} className="-mt-1 text-sm text-ink-muted">
          {quiz.status === 'draft' ? 'Starting publishes this quiz first.' : 'Starting publishes your latest changes first.'}
        </p>
      ) : null}
    </Card>
  );
}

function StatusBadges({ quiz }: { quiz: QuizSummary }) {
  if (quiz.status === 'draft' || quiz.publishedVersion === null) {
    return <Badge tone="neutral" dot>Draft</Badge>;
  }
  return (
    <>
      <Badge tone="success" dot>
        Published v{quiz.publishedVersion}
      </Badge>
      {quiz.hasUnpublishedChanges ? <Badge tone="warning">Unpublished changes</Badge> : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

const STATUS_BADGE: Record<SessionStatus, { label: string; tone: 'success' | 'neutral' | 'danger' | 'warning' }> = {
  active: { label: 'Live', tone: 'success' },
  finished: { label: 'Finished', tone: 'neutral' },
  cancelled: { label: 'Cancelled', tone: 'danger' },
  expired: { label: 'Expired', tone: 'warning' },
};

function LiveNow({ sessions }: { sessions: SessionListItem[] }) {
  return (
    <section aria-labelledby="live-heading" className="stage stage-bg mb-10 rounded-sheet p-5 text-white shadow-pop sm:p-6">
      <h2 id="live-heading" className="mb-4 flex items-center gap-2.5 text-xl font-bold">
        <span aria-hidden="true" className="relative inline-flex h-3 w-3">
          <span className="absolute inset-0 rounded-full bg-good-bright motion-safe:animate-ping" />
          <span className="relative inline-flex h-3 w-3 rounded-full bg-good-bright" />
        </span>
        {sessions.length === 1 ? 'You have a live game' : `You have ${sessions.length} live games`}
      </h2>
      <ul className="flex flex-col gap-3">
        {sessions.map((s) => (
          <li key={s.sessionId} className="flex flex-col gap-3 rounded-tile bg-stage-800/90 p-4 ring-1 ring-white/10 sm:flex-row sm:items-center">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="truncate text-lg font-semibold">{s.quizTitle}</span>
              <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-stage-200">
                <span>
                  PIN <span className="scoreboard text-base text-flare">{formatPin(s.pin)}</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <IconUsers size={16} />
                  {pluralize(s.playerCount, 'player')}
                </span>
                <span>{s.phase === 'LOBBY' ? 'Waiting in the lobby' : 'In progress'}</span>
              </span>
            </div>
            <Button to={`/host/session/${s.sessionId}`} variant="primary" iconRight={<IconChevronRight size={18} />}>
              Open host controls
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function SessionRow({ session: s }: { session: SessionListItem }) {
  const badge = STATUS_BADGE[s.status];
  const when = s.endedAt ?? s.createdAt;
  return (
    <li className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:gap-5">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate font-semibold">{s.quizTitle}</span>
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink-muted">
          <time dateTime={new Date(when).toISOString()}>{formatRelativeTime(when)}</time>
          <span className="inline-flex items-center gap-1.5">
            <IconUsers size={15} />
            {pluralize(s.playerCount, 'player')}
          </span>
        </span>
      </div>
      <div className="flex items-center gap-3">
        <Badge tone={badge.tone}>{badge.label}</Badge>
        {s.status === 'active' ? (
          <Button to={`/host/session/${s.sessionId}`} size="sm" variant="secondary">
            Host controls
          </Button>
        ) : (
          <Button to={`/results/${s.sessionId}`} size="sm" variant="secondary">
            View results
          </Button>
        )}
      </div>
    </li>
  );
}

// ---------------------------------------------------------------------------
// Publish problems
// ---------------------------------------------------------------------------

function PublishIssuesDialog({ problem, onClose }: { problem: PublishProblem | null; onClose: () => void }) {
  const issues = problem?.issues ?? [];
  return (
    <Dialog
      open={problem !== null}
      onClose={onClose}
      title="Fix these before going live"
      description={
        problem
          ? issues.length > 0
            ? `“${problem.quiz.title || 'Untitled quiz'}” can’t be published yet. ${pluralize(issues.length, 'thing needs', 'things need')} attention.`
            : problem.message
          : undefined
      }
      footer={
        problem ? (
          <>
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
            <Button to={`/quiz/${problem.quiz.id}/edit`} variant="primary" icon={<IconEdit size={18} />}>
              Open editor
            </Button>
          </>
        ) : null
      }
    >
      {issues.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {issues.map((issue, i) => {
            const num = issue.questionId ? problem?.numbers[issue.questionId] : undefined;
            return (
              <li key={i} className="flex items-start gap-3 rounded-control bg-paper px-3.5 py-3">
                <IconAlert size={18} className="mt-0.5 shrink-0 text-warn" />
                <span className="text-[0.9375rem]">
                  <span className="font-semibold">{issue.questionId ? (num ? `Question ${num}` : 'A question') : 'Quiz'}:</span> {issue.message}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Decorative
// ---------------------------------------------------------------------------

function ShapeCluster() {
  return (
    <span aria-hidden="true" className="flex gap-2">
      {OPTION_STYLES.slice(0, 4).map((s, i) => (
        <span key={s.letter} className={`flex h-12 w-12 items-center justify-center rounded-xl shadow-tile ${s.tile} ${i % 2 ? 'rotate-6' : '-rotate-6'}`}>
          <s.Icon size={24} />
        </span>
      ))}
    </span>
  );
}
