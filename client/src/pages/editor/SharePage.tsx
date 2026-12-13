/**
 * /quiz/:quizId/share — collaboration access.
 *
 * Owner:
 *   - Create an invite link (role editor/host, expiry, optional max uses + label). The URL is
 *     returned once by the server and shown once here, with a "copy it now" warning.
 *   - Invite links with status (active / expired / revoked / used up) and Revoke.
 *   - People with access, with Remove.
 * Everyone else: read-only people list and "Leave this quiz".
 *
 *   GET    /api/quizzes/:id                          title + role
 *   GET    /api/quizzes/:id/collaborators            people
 *   GET    /api/quizzes/:id/invites                  (owner) links
 *   POST   /api/quizzes/:id/invites                  (owner) → InviteCreated
 *   DELETE /api/quizzes/:id/invites/:inviteId        (owner) revoke
 *   DELETE /api/quizzes/:id/collaborators/:userId    (owner: remove; collaborator: leave)
 */
import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { LIMITS } from '../../../../shared/constants.ts';
import type { Collaborator, CollaboratorRole, InviteCreated, InviteInfo, QuizDraft } from '../../../../shared/types.ts';
import { ApiError, apiDelete, apiGet, apiPost, errorMessage } from '../../lib/api.ts';
import { useAuth } from '../../lib/auth.tsx';
import {
  AppShell,
  Avatar,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  CopyField,
  cx,
  EmptyState,
  ErrorState,
  IconAlert,
  IconArrowLeft,
  IconInfo,
  IconLink,
  IconLogOut,
  IconPlus,
  IconUsers,
  PageHeader,
  Select,
  Skeleton,
  SkeletonText,
  TextField,
  useToast,
  formatRelativeTime,
  type BadgeTone,
} from '../../ui/index.ts';
import { expiryHoursFor, INVITE_EXPIRY_CHOICES, inviteStatus, quizApi, ROLE_DESCRIPTIONS, ROLE_LABELS, type InviteStatus } from './editorModel.ts';

type Load<T> = { status: 'loading' } | { status: 'error'; message: string; notFound?: boolean } | { status: 'ready'; data: T };

const STATUS_BADGE: Record<InviteStatus, { tone: BadgeTone; label: string }> = {
  active: { tone: 'success', label: 'Active' },
  expired: { tone: 'neutral', label: 'Expired' },
  revoked: { tone: 'danger', label: 'Revoked' },
  used_up: { tone: 'warning', label: 'Used up' },
};

export default function SharePage() {
  const { quizId = '' } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { user } = useAuth();

  const [quiz, setQuiz] = useState<Load<QuizDraft>>({ status: 'loading' });
  const [people, setPeople] = useState<Load<Collaborator[]>>({ status: 'loading' });
  const [invites, setInvites] = useState<Load<InviteInfo[]>>({ status: 'loading' });
  const [toRemove, setToRemove] = useState<Collaborator | null>(null);
  const [toRevoke, setToRevoke] = useState<InviteInfo | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);

  const loadPeople = useCallback(async () => {
    setPeople({ status: 'loading' });
    try {
      const res = await apiGet<{ collaborators: Collaborator[] }>(quizApi(quizId, '/collaborators'));
      setPeople({ status: 'ready', data: res.collaborators });
    } catch (err) {
      setPeople({ status: 'error', message: errorMessage(err) });
    }
  }, [quizId]);

  const loadInvites = useCallback(async () => {
    setInvites({ status: 'loading' });
    try {
      const res = await apiGet<{ invites: InviteInfo[] }>(quizApi(quizId, '/invites'));
      setInvites({ status: 'ready', data: res.invites });
    } catch (err) {
      setInvites({ status: 'error', message: errorMessage(err) });
    }
  }, [quizId]);

  const loadAll = useCallback(async () => {
    setQuiz({ status: 'loading' });
    try {
      const res = await apiGet<{ quiz: QuizDraft }>(quizApi(quizId));
      setQuiz({ status: 'ready', data: res.quiz });
      void loadPeople();
      if (res.quiz.role === 'owner') void loadInvites();
    } catch (err) {
      setQuiz({ status: 'error', message: errorMessage(err), notFound: err instanceof ApiError && (err.status === 404 || err.status === 403) });
    }
  }, [quizId, loadPeople, loadInvites]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    document.title = quiz.status === 'ready' ? `Share: ${quiz.data.title || 'Untitled quiz'} — Rally` : 'Share — Rally';
  }, [quiz]);

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------
  async function removePerson() {
    if (!toRemove) return;
    const target = toRemove;
    await apiDelete(quizApi(quizId, `/collaborators/${encodeURIComponent(target.userId)}`));
    setPeople((s) => (s.status === 'ready' ? { status: 'ready', data: s.data.filter((c) => c.userId !== target.userId) } : s));
    toast.success(`${target.displayName} no longer has access`);
  }

  async function revokeInvite() {
    if (!toRevoke) return;
    const target = toRevoke;
    await apiDelete(quizApi(quizId, `/invites/${encodeURIComponent(target.id)}`));
    const now = Date.now();
    setInvites((s) =>
      s.status === 'ready' ? { status: 'ready', data: s.data.map((i) => (i.id === target.id ? { ...i, revokedAt: now, active: false } : i)) } : s,
    );
    toast.success('Invite link revoked');
  }

  /** Errors propagate to the ConfirmDialog, which shows them in place. */
  async function leaveQuiz() {
    if (!user) return;
    await apiDelete(quizApi(quizId, `/collaborators/${encodeURIComponent(user.id)}`));
    toast.success('You left the quiz');
    navigate('/dashboard', { replace: true });
  }

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------
  if (quiz.status === 'loading') {
    return (
      <AppShell>
        <div aria-busy="true" className="flex flex-col gap-6">
          <p role="status" className="sr-only">
            Loading…
          </p>
          <Skeleton className="h-10 w-2/3 max-w-lg" />
          <Card className="flex flex-col gap-4">
            <Skeleton className="h-6 w-48" />
            <SkeletonText lines={3} />
          </Card>
        </div>
      </AppShell>
    );
  }

  if (quiz.status === 'error') {
    return (
      <AppShell>
        {quiz.notFound ? (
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
          <ErrorState title="Couldn’t load sharing settings" message={quiz.message} onRetry={loadAll} />
        )}
      </AppShell>
    );
  }

  const q = quiz.data;
  const owner = q.role === 'owner';
  const title = q.title.trim() || 'Untitled quiz';
  const editPath = `/quiz/${encodeURIComponent(quizId)}/edit`;

  return (
    <AppShell>
      <PageHeader
        back={
          <Link to={editPath} className="inline-flex w-fit items-center gap-1.5 rounded-sm text-sm font-semibold text-ink-muted hover:text-ink">
            <IconArrowLeft size={16} /> Back to the editor
          </Link>
        }
        title={owner ? `Share “${title}”` : 'People with access'}
        description={
          owner
            ? 'Invite teammates to help write this quiz. Each person signs in with their own account.'
            : `Only the owner, ${q.ownerName}, can invite people or change who has access to “${title}”.`
        }
      />

      <div className="flex flex-col gap-8">
        {owner ? (
          <>
            <EditVsPlayNote />
            <InviteForm quizId={quizId} onCreated={(invite) => setInvites((s) => (s.status === 'ready' ? { status: 'ready', data: [invite, ...s.data] } : s))} />
            <InviteList state={invites} onRetry={loadInvites} onRevoke={setToRevoke} />
          </>
        ) : null}

        <PeopleList state={people} owner={owner} meId={user?.id ?? ''} onRetry={loadPeople} onRemove={setToRemove} />

        {!owner ? (
          <Card as="section" aria-labelledby="leave-heading" className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-col gap-1">
              <h2 id="leave-heading" className="text-xl font-bold">
                Leave this quiz
              </h2>
              <p className="text-[0.9375rem] text-ink-muted">
                It disappears from your quizzes and you can’t edit it any more. You’d need a new invite to come back.
              </p>
            </div>
            <Button variant="danger" icon={<IconLogOut size={18} />} onClick={() => setConfirmLeave(true)} className="shrink-0">
              Leave quiz
            </Button>
          </Card>
        ) : null}
      </div>

      <ConfirmDialog
        open={toRemove !== null}
        title={toRemove ? `Remove ${toRemove.displayName}?` : 'Remove person?'}
        message="They lose access right away, including any editor tabs they have open. Their past edits stay."
        confirmLabel="Remove access"
        tone="danger"
        onConfirm={removePerson}
        onClose={() => setToRemove(null)}
      />
      <ConfirmDialog
        open={toRevoke !== null}
        title="Revoke this invite link?"
        message="Nobody new can join with it. People who already joined keep their access — remove them below if needed."
        confirmLabel="Revoke link"
        tone="danger"
        onConfirm={revokeInvite}
        onClose={() => setToRevoke(null)}
      />
      <ConfirmDialog
        open={confirmLeave}
        title={`Leave “${title}”?`}
        message="You’ll lose access straight away. Ask the owner for a new invite if you want to come back."
        confirmLabel="Leave quiz"
        tone="danger"
        onConfirm={leaveQuiz}
        onClose={() => setConfirmLeave(false)}
      />
    </AppShell>
  );
}

// ---------------------------------------------------------------------------
// Explanation: edit link vs play link
// ---------------------------------------------------------------------------

function EditVsPlayNote() {
  return (
    <aside aria-label="About invite links" className="flex gap-3 rounded-card border border-cobalt/25 bg-cobalt-soft p-5 text-[0.9375rem] text-ink">
      <IconInfo size={22} className="mt-0.5 shrink-0 text-cobalt-strong" />
      <div className="flex flex-col gap-1.5">
        <p className="font-semibold">An invite link is for editing, not for playing.</p>
        <p className="text-ink-muted">
          Players never need it: when you start a live game they join with the game PIN or QR code shown on the big screen. Invite links let a
          signed-in teammate open this editor. They can’t publish or host live games unless you give them the <strong className="text-ink">Host</strong>{' '}
          role.
        </p>
      </div>
    </aside>
  );
}

// ---------------------------------------------------------------------------
// Create invite
// ---------------------------------------------------------------------------

function describeExpiry(hours: number | null, maxUses: number | null): string {
  const uses = maxUses === null ? '' : `${maxUses} ${maxUses === 1 ? 'use' : 'uses'}`;
  if (hours === null) return uses ? `It stops working after ${uses}` : 'It never expires';
  const when = hours % 24 === 0 ? `${hours / 24} day${hours === 24 ? '' : 's'}` : `${hours} hours`;
  return `It expires in ${when}${uses ? ` or after ${uses}` : ''}`;
}

function InviteForm({ quizId, onCreated }: { quizId: string; onCreated: (invite: InviteInfo) => void }) {
  const toast = useToast();
  const formId = useId();
  const [role, setRole] = useState<CollaboratorRole>('editor');
  const [expiry, setExpiry] = useState('72');
  const [maxUses, setMaxUses] = useState('');
  const [label, setLabel] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [maxUsesError, setMaxUsesError] = useState<string | null>(null);
  const [created, setCreated] = useState<InviteCreated | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    const trimmed = maxUses.trim();
    let uses: number | null = null;
    if (trimmed) {
      const n = Number(trimmed);
      if (!Number.isInteger(n) || n < 1 || n > LIMITS.maxInviteUses) {
        setMaxUsesError(`Enter a whole number from 1 to ${LIMITS.maxInviteUses}, or leave it empty for no limit.`);
        document.getElementById(`${formId}-uses`)?.focus();
        return;
      }
      uses = n;
    }
    setMaxUsesError(null);
    const hours = expiryHoursFor(expiry); // null = never expires
    setSubmitting(true);
    try {
      const res = await apiPost<InviteCreated>(quizApi(quizId, '/invites'), { role, label: label.trim(), expiresInHours: hours, maxUses: uses });
      setCreated(res);
      onCreated(res.invite);
      setLabel('');
      setMaxUses('');
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  if (created) {
    const hours = created.invite.expiresAt === null ? null : Math.round((created.invite.expiresAt - created.invite.createdAt) / 3600_000);
    return (
      <Card as="section" aria-labelledby={`${formId}-created`} className="flex flex-col gap-5 border-2 border-good">
        <div className="flex flex-col gap-1">
          <h2 id={`${formId}-created`} className="text-xl font-bold">
            Invite link ready
          </h2>
          <p className="text-[0.9375rem] text-ink-muted">
            Anyone who opens it and signs in joins as <strong className="text-ink">{ROLE_LABELS[created.invite.role]}</strong>.{' '}
            {describeExpiry(hours, created.invite.maxUses)}.
          </p>
        </div>
        <CopyField label="Invite link" value={created.url} copyLabel="Copy link" onCopied={() => toast.success('Invite link copied')} />
        <p role="note" className="flex items-start gap-2 rounded-control bg-warn-soft px-4 py-3 text-sm font-semibold text-warn">
          <IconAlert size={18} className="mt-px shrink-0" />
          Copy it now — for security, this link won’t be shown again. If you lose it, revoke it and create a new one.
        </p>
        <div className="flex flex-wrap gap-3">
          <Button variant="primary" onClick={() => setCreated(null)}>
            Done
          </Button>
          <Button variant="ghost" icon={<IconPlus size={18} />} onClick={() => setCreated(null)}>
            Create another link
          </Button>
        </div>
      </Card>
    );
  }

  return (
    <Card as="section" aria-labelledby={`${formId}-heading`}>
      <form onSubmit={submit} className="flex flex-col gap-6" noValidate>
        <div className="flex flex-col gap-1">
          <h2 id={`${formId}-heading`} className="text-xl font-bold">
            Create an invite link
          </h2>
          <p className="text-[0.9375rem] text-ink-muted">Send it to the people you want to write with. You can revoke it at any time.</p>
        </div>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-semibold text-ink">What can they do?</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {(['editor', 'host'] as const).map((r) => (
              <label
                key={r}
                className={cx(
                  'flex cursor-pointer gap-3 rounded-tile border-2 p-4 transition-colors',
                  'has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-cobalt',
                  role === r ? 'border-ink bg-surface shadow-key' : 'border-line bg-surface hover:border-line-strong',
                )}
              >
                <input
                  type="radio"
                  name={`${formId}-role`}
                  value={r}
                  checked={role === r}
                  onChange={() => setRole(r)}
                  className="mt-1 h-5 w-5 shrink-0 accent-ink"
                />
                <span className="flex flex-col gap-1">
                  <span className="font-semibold text-ink">{ROLE_LABELS[r]}</span>
                  <span className="text-sm text-ink-muted">{ROLE_DESCRIPTIONS[r]}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="grid gap-4 sm:grid-cols-2">
          <Select
            label="Link expires after"
            value={expiry}
            onChange={(e) => setExpiry(e.target.value)}
            options={INVITE_EXPIRY_CHOICES.map((c) => ({ value: c.value, label: c.label }))}
          />
          <TextField
            id={`${formId}-uses`}
            label="Maximum uses"
            optional
            type="number"
            inputMode="numeric"
            min={1}
            max={LIMITS.maxInviteUses}
            step={1}
            placeholder="No limit"
            value={maxUses}
            error={maxUsesError}
            hint="How many people can join with this link."
            onChange={(e) => {
              setMaxUses(e.target.value);
              if (maxUsesError) setMaxUsesError(null);
            }}
          />
        </div>

        <TextField
          label="Label"
          optional
          maxLength={LIMITS.inviteLabel}
          showCount
          placeholder="e.g. Marketing team"
          hint="Only you see this, to tell your links apart."
          value={label}
          onChange={(e) => setLabel(e.target.value)}
        />

        {formError ? <ErrorState variant="inline" title="Couldn’t create the link" message={formError} /> : null}

        <div>
          <Button type="submit" variant="primary" icon={<IconLink size={18} />} loading={submitting} loadingText="Creating…">
            Create invite link
          </Button>
        </div>
      </form>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Invite list
// ---------------------------------------------------------------------------

function InviteList({ state, onRetry, onRevoke }: { state: Load<InviteInfo[]>; onRetry: () => void; onRevoke: (invite: InviteInfo) => void }) {
  return (
    <section aria-labelledby="invites-heading" className="flex flex-col gap-3">
      <h2 id="invites-heading" className="text-xl font-bold">
        Invite links
      </h2>
      {state.status === 'loading' ? (
        <Card padding="none" aria-busy="true">
          <p role="status" className="sr-only">
            Loading invite links…
          </p>
          {Array.from({ length: 2 }, (_, i) => (
            <div key={i} className="flex items-center gap-4 border-b border-line px-5 py-4 last:border-0">
              <div className="flex flex-1 flex-col gap-2">
                <Skeleton className="h-5 w-1/3" />
                <Skeleton className="h-4 w-1/2" />
              </div>
              <Skeleton className="h-10 w-24 rounded-control" />
            </div>
          ))}
        </Card>
      ) : state.status === 'error' ? (
        <ErrorState variant="inline" title="Couldn’t load invite links" message={state.message} onRetry={onRetry} />
      ) : state.data.length === 0 ? (
        <p className="rounded-card border-2 border-dashed border-line-strong px-5 py-6 text-[0.9375rem] text-ink-muted">
          No invite links yet. Links you create show up here so you can revoke them.
        </p>
      ) : (
        <Card padding="none">
          <ul className="divide-y divide-line">
            {state.data.map((invite) => {
              const status = inviteStatus(invite);
              const badge = STATUS_BADGE[status];
              const now = Date.now();
              return (
                <li key={invite.id} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center">
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-ink">{invite.label || 'Invite link'}</span>
                      <Badge tone={badge.tone} dot>
                        {badge.label}
                      </Badge>
                      <Badge tone="outline">{ROLE_LABELS[invite.role]}</Badge>
                    </div>
                    <p className="text-sm text-ink-muted">
                      Created {formatRelativeTime(invite.createdAt, now)}
                      {' · '}
                      {invite.revokedAt !== null
                        ? `Revoked ${formatRelativeTime(invite.revokedAt, now)}`
                        : invite.expiresAt === null
                          ? 'Never expires'
                          : invite.expiresAt <= now
                            ? `Expired ${formatRelativeTime(invite.expiresAt, now)}`
                            : `Expires ${formatRelativeTime(invite.expiresAt, now)}`}
                      {' · '}
                      {invite.maxUses !== null ? `${invite.useCount} of ${invite.maxUses} uses` : `${invite.useCount} ${invite.useCount === 1 ? 'use' : 'uses'}`}
                    </p>
                  </div>
                  {status === 'active' ? (
                    <Button size="sm" variant="ghost" className="text-bad! shrink-0" onClick={() => onRevoke(invite)}>
                      Revoke
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// People with access
// ---------------------------------------------------------------------------

function PeopleList({
  state,
  owner,
  meId,
  onRetry,
  onRemove,
}: {
  state: Load<Collaborator[]>;
  owner: boolean;
  meId: string;
  onRetry: () => void;
  onRemove: (c: Collaborator) => void;
}) {
  return (
    <section aria-labelledby="people-heading" className="flex flex-col gap-3">
      <h2 id="people-heading" className="text-xl font-bold">
        {owner ? 'People with access' : 'Who’s on this quiz'}
      </h2>
      {state.status === 'loading' ? (
        <Card padding="none" aria-busy="true">
          <p role="status" className="sr-only">
            Loading people…
          </p>
          {Array.from({ length: 3 }, (_, i) => (
            <div key={i} className="flex items-center gap-3 border-b border-line px-5 py-4 last:border-0">
              <Skeleton className="h-10 w-10 rounded-full" />
              <div className="flex flex-1 flex-col gap-2">
                <Skeleton className="h-5 w-40" />
                <Skeleton className="h-4 w-56" />
              </div>
            </div>
          ))}
        </Card>
      ) : state.status === 'error' ? (
        <ErrorState variant="inline" title="Couldn’t load people" message={state.message} onRetry={onRetry} />
      ) : state.data.length <= 1 && owner ? (
        <>
          <PeopleRows people={state.data} owner={owner} meId={meId} onRemove={onRemove} />
          <EmptyState
            headingLevel="h3"
            icon={<IconUsers size={32} />}
            title="It’s just you so far"
            description="Create an invite link above and share it with the teammates who’ll help write the questions."
          />
        </>
      ) : (
        <PeopleRows people={state.data} owner={owner} meId={meId} onRemove={onRemove} />
      )}
    </section>
  );
}

function PeopleRows({ people, owner, meId, onRemove }: { people: Collaborator[]; owner: boolean; meId: string; onRemove: (c: Collaborator) => void }) {
  if (people.length === 0) return null;
  return (
    <Card padding="none">
      <ul className="divide-y divide-line">
        {people.map((c) => (
          <li key={c.userId} className="flex items-center gap-3 px-5 py-4">
            <Avatar name={c.displayName} id={c.userId} size="md" decorative />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="flex flex-wrap items-center gap-2 font-semibold text-ink">
                <span className="truncate">{c.displayName}</span>
                {c.userId === meId ? <span className="text-sm font-normal text-ink-subtle">(you)</span> : null}
              </span>
              <span className="truncate text-sm text-ink-muted">
                {c.email ? `${c.email} · ` : ''}
                {c.role === 'owner' ? 'Created the quiz' : `Joined ${formatRelativeTime(c.addedAt)}`}
              </span>
            </div>
            <Badge tone={c.role === 'owner' ? 'ink' : c.role === 'host' ? 'info' : 'neutral'}>{ROLE_LABELS[c.role]}</Badge>
            {owner && c.role !== 'owner' ? (
              <Button size="sm" variant="ghost" className="text-bad! shrink-0" onClick={() => onRemove(c)}>
                Remove
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </Card>
  );
}
