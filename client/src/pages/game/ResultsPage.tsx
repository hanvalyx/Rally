/**
 * Results — /results/:sessionId (signed in: session host, or a quiz collaborator with launch).
 * GET /api/sessions/:id/results → summary, standings, per-question stats; CSV export link.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import type { QuestionStats, SessionResults, SessionStatus } from '../../../../shared/types.ts';
import { ApiError, apiGet, errorMessage } from '../../lib/api.ts';
import { optionStyle, QUESTION_TYPE_LABELS } from '../../game-ui/index.ts';
import {
  AppShell,
  Badge,
  Button,
  Card,
  cx,
  EmptyState,
  ErrorState,
  formatDateTime,
  formatNumber,
  formatSeconds,
  IconArrowLeft,
  IconCheck,
  IconClock,
  IconDownload,
  IconPlay,
  IconTrophy,
  IconUsers,
  PageHeader,
  pluralize,
  Skeleton,
  SkeletonText,
  type BadgeTone,
} from '../../ui/index.ts';
import { useDocumentTitle } from './components/hooks.ts';

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; error: unknown }
  | { status: 'ready'; data: SessionResults };

const STATUS_BADGE: Record<SessionStatus, { label: string; tone: BadgeTone }> = {
  active: { label: 'Live now', tone: 'brand' },
  finished: { label: 'Finished', tone: 'success' },
  cancelled: { label: 'Ended early', tone: 'warning' },
  expired: { label: 'Expired', tone: 'neutral' },
};

export default function ResultsPage() {
  const { sessionId = '' } = useParams<{ sessionId: string }>();
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [reloading, setReloading] = useState(false);

  const load = useCallback(
    async (initial: boolean) => {
      if (initial) setState({ status: 'loading' });
      else setReloading(true);
      try {
        const data = await apiGet<SessionResults>(`/api/sessions/${encodeURIComponent(sessionId)}/results`);
        setState({ status: 'ready', data });
      } catch (error) {
        setState({ status: 'error', error });
      } finally {
        setReloading(false);
      }
    },
    [sessionId],
  );

  useEffect(() => {
    void load(true);
  }, [load]);

  useDocumentTitle(state.status === 'ready' ? `Results · ${state.data.quizTitle || 'Live game'} · Rally` : 'Results · Rally');

  const back = (
    <Link to="/dashboard" className="inline-flex items-center gap-1.5 text-sm font-semibold text-cobalt-strong hover:underline">
      <IconArrowLeft size={16} />
      My quizzes
    </Link>
  );

  if (state.status === 'loading') {
    return (
      <AppShell width="wide">
        <div role="status" aria-label="Loading results" className="flex flex-col gap-8">
          <div className="flex flex-col gap-3">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-10 w-2/3 max-w-xl" />
            <Skeleton className="h-5 w-80 max-w-full" />
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-24 rounded-card" />
            ))}
          </div>
          <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <Card>
              <SkeletonText lines={6} />
            </Card>
            <Card>
              <SkeletonText lines={8} />
            </Card>
          </div>
        </div>
      </AppShell>
    );
  }

  if (state.status === 'error') {
    const err = state.error;
    const missing = err instanceof ApiError && (err.status === 404 || err.status === 403);
    return (
      <AppShell width="wide">
        <PageHeader back={back} title="Game results" />
        <ErrorState
          title={missing ? 'Results not found' : "Couldn't load the results"}
          message={
            missing
              ? "This game doesn't exist, or you don't have access to its results. Only the host and the quiz's hosts can see them."
              : errorMessage(err)
          }
          onRetry={missing ? undefined : () => void load(false)}
          retrying={reloading}
          actions={
            missing ? (
              <Button to="/dashboard" variant="primary">
                Back to my quizzes
              </Button>
            ) : undefined
          }
        />
      </AppShell>
    );
  }

  const data = state.data;
  const badge = STATUS_BADGE[data.status] ?? STATUS_BADGE.finished;
  const csvHref = `/api/sessions/${encodeURIComponent(data.sessionId)}/results.csv`;
  const scored = data.questions.filter((q) => q.type !== 'poll');
  const answeredScored = scored.reduce((n, q) => n + q.answeredCount, 0);
  const correctScored = scored.reduce((n, q) => n + q.correctCount, 0);
  const accuracy = answeredScored > 0 ? Math.round((correctScored / answeredScored) * 100) : null;
  const winners = data.standings.filter((e) => e.rank === 1 && e.score > 0);
  const played = data.questions.filter((q) => q.answeredCount > 0).length;

  return (
    <AppShell width="wide">
      <PageHeader
        back={back}
        title={data.quizTitle || 'Untitled quiz'}
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <Badge tone={badge.tone} dot>
              {badge.label}
            </Badge>
            <span>{formatDateTime(data.createdAt)}</span>
            <span aria-hidden="true">·</span>
            <span>{pluralize(data.playerCount, 'player')}</span>
          </span>
        }
        actions={
          <>
            {data.status === 'active' ? (
              <Button to={`/host/session/${encodeURIComponent(data.sessionId)}`} icon={<IconPlay size={18} />}>
                Back to the live game
              </Button>
            ) : null}
            <Button href={csvHref} download variant="primary" icon={<IconDownload size={18} />}>
              Download CSV
            </Button>
          </>
        }
      />

      {data.status === 'active' ? (
        <p role="status" className="mb-6 rounded-control border border-flare-strong/40 bg-flare-soft px-4 py-3 text-[0.9375rem] font-medium text-ink">
          This game is still running, so these results may change. Reload to see the latest.
        </p>
      ) : null}

      {/* Summary */}
      <section aria-label="Summary" className="mb-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat icon={<IconUsers size={20} />} label="Players" value={formatNumber(data.playerCount)} />
        <Stat icon={<IconCheck size={20} />} label="Average accuracy" value={accuracy === null ? '—' : `${accuracy}%`} hint={scored.length ? 'Scored questions only' : 'No scored questions'} />
        <Stat icon={<IconClock size={20} />} label="Questions played" value={`${formatNumber(played)} / ${formatNumber(data.questions.length)}`} />
        <Stat
          icon={<IconTrophy size={20} />}
          label={winners.length > 1 ? 'Winners (tied)' : 'Winner'}
          value={winners.length ? winners.map((w) => w.nickname).join(', ') : '—'}
          hint={winners.length ? `${formatNumber(winners[0].score)} points` : undefined}
          truncate
        />
      </section>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        {/* Standings */}
        <Card as="section" padding="none" aria-labelledby="standings-heading" className="overflow-hidden">
          <h2 id="standings-heading" className="border-b border-line px-5 py-4 text-xl font-bold">
            Final standings
          </h2>
          {data.standings.length === 0 ? (
            <div className="p-5">
              <EmptyState title="No one joined this game" description="Players appear here once they join with the PIN." headingLevel="h3" icon={<IconUsers size={32} />} />
            </div>
          ) : (
            <div className="max-h-[70vh] overflow-y-auto">
              <table className="w-full border-collapse text-left">
                <caption className="sr-only">Final standings, ranked by score</caption>
                <thead className="sticky top-0 z-10 bg-paper text-sm text-ink-muted">
                  <tr>
                    <th scope="col" className="w-20 px-5 py-2.5 font-semibold">
                      Rank
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-semibold">
                      Player
                    </th>
                    <th scope="col" className="px-5 py-2.5 text-right font-semibold">
                      Score
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.standings.map((e) => (
                    <tr key={e.playerId} className="border-t border-line">
                      <td className="px-5 py-2.5">
                        <RankBadge rank={e.rank} />
                      </td>
                      <th scope="row" className="max-w-[16rem] truncate px-3 py-2.5 font-semibold text-ink">
                        {e.nickname}
                      </th>
                      <td className="scoreboard px-5 py-2.5 text-right text-lg text-ink">{formatNumber(e.score)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        {/* Per-question */}
        <section aria-labelledby="questions-heading" className="flex flex-col gap-4">
          <h2 id="questions-heading" className="text-xl font-bold">
            Question breakdown
          </h2>
          {data.questions.length === 0 ? (
            <EmptyState title="No questions" description="This game had no questions to report on." headingLevel="h3" />
          ) : (
            <ol className="flex flex-col gap-4">
              {data.questions.map((q) => (
                <QuestionCard key={`${q.index}-${q.questionId}`} q={q} playerCount={data.playerCount} />
              ))}
            </ol>
          )}
        </section>
      </div>
    </AppShell>
  );
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

function Stat({ icon, label, value, hint, truncate }: { icon: ReactNode; label: string; value: string; hint?: string; truncate?: boolean }) {
  return (
    <Card padding="sm" className="flex flex-col gap-1.5">
      <span className="flex items-center gap-2 text-sm font-semibold text-ink-muted">
        <span className="text-ink-subtle">{icon}</span>
        {label}
      </span>
      <span className={cx('text-2xl font-bold text-ink', truncate && 'truncate')} title={truncate ? value : undefined}>
        {value}
      </span>
      {hint ? <span className="text-sm text-ink-subtle">{hint}</span> : null}
    </Card>
  );
}

function RankBadge({ rank }: { rank: number }) {
  const medal = rank === 1 ? 'bg-flare text-ink' : rank === 2 ? 'bg-stage-100 text-ink' : rank === 3 ? 'bg-opt-a text-on-opt-a' : 'bg-paper text-ink-muted';
  return (
    <span className={cx('scoreboard inline-flex h-8 min-w-8 items-center justify-center rounded-full px-2 text-base', medal)}>
      <span className="sr-only">Rank </span>
      {rank}
    </span>
  );
}

function QuestionCard({ q, playerCount }: { q: QuestionStats; playerCount: number }) {
  const poll = q.type === 'poll';
  const pct = q.answeredCount > 0 ? Math.round((q.correctCount / q.answeredCount) * 100) : null;
  const total = Object.values(q.counts).reduce((a, b) => a + b, 0);
  const max = Math.max(1, ...q.options.map((o) => q.counts[o.id] ?? 0));
  const headingId = `q-${q.index}-heading`;

  return (
    <Card as="li" aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-bold text-ink-muted">Question {q.index + 1}</span>
          <Badge tone="outline">{QUESTION_TYPE_LABELS[q.type]}</Badge>
        </div>
        <h3 id={headingId} className="text-lg font-bold leading-snug text-ink">
          {q.prompt || 'Untitled question'}
        </h3>
      </div>

      <dl className="grid grid-cols-3 gap-3 rounded-control bg-paper p-3 text-sm">
        <div className="flex flex-col gap-0.5">
          <dt className="text-ink-muted">{poll ? 'Votes' : 'Correct'}</dt>
          <dd className="text-xl font-bold text-ink">{poll ? formatNumber(q.answeredCount) : pct === null ? '—' : `${pct}%`}</dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-ink-muted">Answered</dt>
          <dd className="text-xl font-bold text-ink">
            {formatNumber(q.answeredCount)}
            <span className="text-sm font-medium text-ink-muted"> / {formatNumber(playerCount)}</span>
          </dd>
        </div>
        <div className="flex flex-col gap-0.5">
          <dt className="text-ink-muted">Avg. time</dt>
          <dd className="text-xl font-bold text-ink">{q.averageResponseMs === null ? '—' : formatSeconds(q.averageResponseMs)}</dd>
        </div>
      </dl>

      {q.answeredCount === 0 ? (
        <p className="text-sm text-ink-muted">No answers were submitted for this question.</p>
      ) : (
        <ul aria-label="Answer distribution" className="flex flex-col gap-2.5">
          {q.options.map((o, i) => {
            const s = optionStyle(i);
            const count = q.counts[o.id] ?? 0;
            const share = total > 0 ? Math.round((count / total) * 100) : 0;
            const correct = !poll && o.isCorrect;
            return (
              <li key={o.id} className="flex flex-col gap-1">
                <div className="flex items-center gap-2 text-[0.9375rem]">
                  <span aria-hidden="true" className={cx('flex shrink-0 items-center gap-1', s.text)}>
                    <s.Icon size={18} />
                  </span>
                  <span className="scoreboard shrink-0 text-ink" aria-hidden="true">
                    {s.letter}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-medium text-ink">
                    <span className="sr-only">Option {s.letter}: </span>
                    {o.text || `Answer ${s.letter}`}
                  </span>
                  {correct ? (
                    <Badge tone="success" icon={<IconCheck size={12} strokeWidth={3} />}>
                      Correct
                    </Badge>
                  ) : null}
                  <span className="w-20 shrink-0 text-right text-sm font-semibold tabular-nums text-ink">
                    {formatNumber(count)} <span className="font-normal text-ink-muted">· {share}%</span>
                  </span>
                </div>
                <div className="h-2.5 overflow-hidden rounded-full bg-paper" aria-hidden="true">
                  <div className={cx('h-full rounded-full', s.bg, !correct && !poll && q.options.some((x) => x.isCorrect) && 'opacity-50')} style={{ width: `${(count / max) * 100}%` }} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
