/**
 * /invite/:token — accept a collaboration invite (the user is already signed in via RequireAuth).
 *   GET  /api/invites/:token          → InvitePreview (never consumes a use)
 *   POST /api/invites/:token/redeem   → { quizId, role } (explicit Accept only), 410 if no longer valid
 * Already a member → straight link to the editor; an editor opening a host invite is offered
 * "Upgrade to host" (redeem upgrades, never downgrades). Invalid links get friendly, specific copy.
 */
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type { CollaboratorRole, InvitePreview, QuizRole } from '../../../../shared/types.ts';
import { ApiError, apiGet, apiPost, errorMessage } from '../../lib/api.ts';
import { useAuth } from '../../lib/auth.tsx';
import { AuthLayout, Button, Card, ErrorState, IconAlert, IconCheck, IconUsers, Spinner, useToast } from '../../ui/index.ts';
import { inviteRedeemMode, ROLE_DESCRIPTIONS, ROLE_LABELS } from './editorModel.ts';

type State =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; invite: InvitePreview };

const CURRENT_ROLE_PHRASE: Record<QuizRole, string> = { owner: 'the owner', host: 'a Host', editor: 'an Editor' };

const INVALID_COPY: Record<NonNullable<InvitePreview['reason']>, { title: string; body: string }> = {
  not_found: {
    title: 'This invite link doesn’t work',
    body: 'Check that you copied the whole link. If it still doesn’t work, ask the quiz owner for a new one.',
  },
  revoked: {
    title: 'This invite was cancelled',
    body: 'The quiz owner revoked this link. Ask them for a new invite if you still need access.',
  },
  expired: {
    title: 'This invite has expired',
    body: 'Invite links only work for a limited time. Ask the quiz owner to send you a fresh one.',
  },
  exhausted: {
    title: 'This invite has been used up',
    body: 'It has already been used the maximum number of times. Ask the quiz owner for another link.',
  },
  removed: {
    title: 'Your access to this quiz was removed',
    body: 'This link was created before you were removed, so it no longer works for you. Ask the quiz owner for a new invite if you need access again.',
  },
};

export default function InviteRedeemPage() {
  const { token = '' } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { user, logout } = useAuth();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [accepting, setAccepting] = useState(false);
  const [acceptError, setAcceptError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setState({ status: 'loading' });
    try {
      const invite = await apiGet<InvitePreview>(`/api/invites/${encodeURIComponent(token)}`);
      setState({ status: 'ready', invite });
    } catch (err) {
      setState({ status: 'error', message: errorMessage(err) });
    }
  }, [token]);

  useEffect(() => {
    document.title = 'Join a quiz — Rally';
    void load();
  }, [load]);

  async function accept() {
    setAccepting(true);
    setAcceptError(null);
    try {
      const res = await apiPost<{ quizId: string; role: CollaboratorRole }>(`/api/invites/${encodeURIComponent(token)}/redeem`);
      const invite = state.status === 'ready' ? state.invite : null;
      const title = invite?.quizTitle;
      if (invite && inviteRedeemMode(invite) === 'upgrade') {
        toast.success(title ? `You’re now a Host of “${title}”` : 'You’re now a Host of this quiz');
      } else {
        toast.success(title ? `You’re now helping with “${title}”` : 'You joined the quiz');
      }
      navigate(`/quiz/${encodeURIComponent(res.quizId)}/edit`, { replace: true });
    } catch (err) {
      setAccepting(false);
      if (err instanceof ApiError && err.status === 410) {
        // It stopped being valid since we loaded it: show the specific reason.
        await load();
        return;
      }
      setAcceptError(errorMessage(err));
    }
  }

  async function switchAccount() {
    try {
      await logout();
    } finally {
      navigate(`/login?next=${encodeURIComponent(`/invite/${token}`)}`, { replace: true });
    }
  }

  const signedInAs = user ? (
    <p>
      Signed in as <strong className="text-ink">{user.displayName}</strong>.{' '}
      <button type="button" onClick={() => void switchAccount()} className="font-semibold text-cobalt-strong underline underline-offset-2 hover:no-underline">
        Use a different account
      </button>
    </p>
  ) : null;

  // ---------------------------------------------------------------------------
  if (state.status === 'loading') {
    return (
      <AuthLayout title="Checking your invite…">
        <p role="status" className="flex items-center gap-2 text-ink-muted">
          <Spinner size={18} /> One moment.
        </p>
      </AuthLayout>
    );
  }

  if (state.status === 'error') {
    return (
      <AuthLayout title="Couldn’t check this invite" footer={signedInAs}>
        <ErrorState title="Something went wrong" message={state.message} onRetry={load} />
      </AuthLayout>
    );
  }

  const invite = state.invite;

  if (!invite.valid || !invite.quizId) {
    const copy = INVALID_COPY[invite.reason ?? 'not_found'];
    return (
      <AuthLayout title={copy.title} footer={signedInAs}>
        <Card className="flex flex-col gap-4">
          <p className="flex items-start gap-3 text-[0.9375rem] text-ink-muted">
            <IconAlert size={22} className="mt-0.5 shrink-0 text-warn" />
            {copy.body}
          </p>
          <Button to="/dashboard" variant="secondary">
            Go to my quizzes
          </Button>
        </Card>
      </AuthLayout>
    );
  }

  const quizTitle = invite.quizTitle?.trim() || 'Untitled quiz';
  const editPath = `/quiz/${encodeURIComponent(invite.quizId)}/edit`;
  const mode = inviteRedeemMode(invite);

  if (mode === 'member') {
    const current = invite.currentRole;
    return (
      <AuthLayout
        title="You already have access"
        description={current ? `You’re already ${CURRENT_ROLE_PHRASE[current]} of “${quizTitle}”.` : `You can already edit “${quizTitle}”.`}
        footer={signedInAs}
      >
        <Card className="flex flex-col gap-4">
          <p className="flex items-start gap-3 text-[0.9375rem] text-ink-muted">
            <IconCheck size={22} className="mt-0.5 shrink-0 text-good" />
            Nothing to accept — this invite won’t be used up.
          </p>
          <Button to={editPath} variant="primary" size="lg" fullWidth>
            Open the editor
          </Button>
        </Card>
      </AuthLayout>
    );
  }

  if (mode === 'upgrade') {
    // An editor opening a host invite: redeeming upgrades them (it never downgrades anyone).
    return (
      <AuthLayout
        title={`Become a Host of “${quizTitle}”?`}
        description={`${invite.invitedBy ? `${invite.invitedBy} invited you to host this quiz.` : 'You’ve been invited to host this quiz.'} You’re an Editor on it now.`}
        footer={signedInAs}
      >
        <Card className="flex flex-col gap-5">
          <div className="flex items-start gap-3">
            <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-flare text-ink">
              <IconUsers size={22} />
            </span>
            <div className="flex flex-col gap-1">
              <p className="font-semibold text-ink">You’ll become a {ROLE_LABELS.host}</p>
              <p className="text-sm text-ink-muted">{ROLE_DESCRIPTIONS.host}</p>
            </div>
          </div>
          {acceptError ? <ErrorState variant="inline" title="Couldn’t upgrade your access" message={acceptError} /> : null}
          <div className="flex flex-col gap-3">
            <Button variant="primary" size="lg" fullWidth onClick={() => void accept()} loading={accepting} loadingText="Upgrading…">
              Upgrade to host
            </Button>
            <Button to={editPath} variant="ghost" fullWidth disabled={accepting}>
              Not now — open the editor
            </Button>
          </div>
        </Card>
      </AuthLayout>
    );
  }

  const role = invite.role ?? 'editor';
  return (
    <AuthLayout
      title={`Join “${quizTitle}”?`}
      description={invite.invitedBy ? `${invite.invitedBy} invited you to help write this quiz.` : 'You’ve been invited to help write this quiz.'}
      footer={signedInAs}
    >
      <Card className="flex flex-col gap-5">
        <div className="flex items-start gap-3">
          <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-flare text-ink">
            <IconUsers size={22} />
          </span>
          <div className="flex flex-col gap-1">
            <p className="font-semibold text-ink">You’ll join as {ROLE_LABELS[role]}</p>
            <p className="text-sm text-ink-muted">{ROLE_DESCRIPTIONS[role]}</p>
          </div>
        </div>
        {acceptError ? <ErrorState variant="inline" title="Couldn’t accept the invite" message={acceptError} /> : null}
        <div className="flex flex-col gap-3">
          <Button variant="primary" size="lg" fullWidth onClick={() => void accept()} loading={accepting} loadingText="Joining…">
            Accept and open the editor
          </Button>
          <Button to="/dashboard" variant="ghost" fullWidth disabled={accepting}>
            Not now
          </Button>
        </div>
        <p className="text-xs text-ink-subtle">
          This gives you access to edit the quiz, not to play it. Players join live games with a PIN — <Link to="/join" className="underline underline-offset-2">join a game</Link>{' '}
          instead if that’s what you’re after.
        </p>
      </Card>
    </AuthLayout>
  );
}
