/**
 * Sign in with email + password; honours ?next= (same-site paths only, via safeNext).
 * ?reauth=1 (sent by "Sign in again" buttons after a 401) re-checks the session with the
 * server before deciding, so a stale signed-in state can't bounce straight back to `next`.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { LIMITS } from '../../../shared/constants.ts';
import { loginSchema } from '../../../shared/validation.ts';
import { ApiError, errorMessage } from '../lib/api.ts';
import { safeNext, useAuth } from '../lib/auth.tsx';
import { AuthLayout } from '../ui/AuthLayout.tsx';
import { Button, IconButton } from '../ui/Button.tsx';
import { TextField } from '../ui/fields.tsx';
import { IconAlert, IconEye } from '../ui/icons.tsx';
import { PageLoader } from '../ui/PageLoader.tsx';

type Field = 'email' | 'password';

export default function LoginPage() {
  const { user, loading, expired, login, refresh } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const rawNext = params.get('next');
  const next = safeNext(rawNext);
  const reauth = params.get('reauth') === '1';
  const [checking, setChecking] = useState(reauth);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<Field, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const justSignedIn = useRef(false);

  useEffect(() => {
    document.title = 'Sign in — Rally';
  }, []);

  // Sent here because something got a 401: ask the server before trusting a cached user.
  useEffect(() => {
    if (!reauth) return;
    let live = true;
    void refresh().finally(() => {
      if (live) setChecking(false);
    });
    return () => {
      live = false;
    };
  }, [reauth, refresh]);

  if (loading || checking) return <PageLoader tone="light" />;
  // Already signed in (and not mid-submit): go straight to the destination.
  if (user && !expired && !justSignedIn.current) return <Navigate to={next} replace />;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    const parsed = loginSchema.safeParse({ email, password });
    if (!parsed.success) {
      const errs: Partial<Record<Field, string>> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0] as Field;
        if (!errs[key]) errs[key] = key === 'password' && password.length === 0 ? 'Enter your password' : issue.message;
      }
      if (!email.trim()) errs.email = 'Enter your email address';
      setFieldErrors(errs);
      (errs.email ? emailRef : passwordRef).current?.focus();
      return;
    }
    setFieldErrors({});
    setSubmitting(true);
    try {
      justSignedIn.current = true;
      await login(parsed.data.email, parsed.data.password);
      navigate(next, { replace: true });
    } catch (err) {
      justSignedIn.current = false;
      setSubmitting(false);
      if (err instanceof ApiError && err.status === 401) {
        setFormError('That email and password don’t match an account. Check them and try again.');
        passwordRef.current?.select();
      } else {
        setFormError(errorMessage(err));
      }
    }
  }

  const registerHref = rawNext ? `/register?next=${encodeURIComponent(next)}` : '/register';

  return (
    <AuthLayout
      title="Sign in"
      description="Pick up your quizzes, invites and live games."
      footer={
        <p>
          New to Rally?{' '}
          <Link to={registerHref} className="font-semibold text-cobalt-strong underline underline-offset-4 hover:text-ink">
            Create an account
          </Link>
        </p>
      }
    >
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
        {expired && user && !formError ? (
          <p role="status" className="rounded-control border border-cobalt/25 bg-cobalt-soft p-3.5 text-sm font-medium text-ink">
            You were signed out. Sign in again to pick up where you left off.
          </p>
        ) : null}
        {formError ? (
          <div role="alert" className="flex items-start gap-2.5 rounded-control border border-bad/30 bg-bad-soft p-3.5 text-sm font-medium text-bad">
            <IconAlert size={18} className="mt-px shrink-0" />
            <p>{formError}</p>
          </div>
        ) : null}
        <TextField
          ref={emailRef}
          label="Email"
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          maxLength={LIMITS.emailMax}
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            if (fieldErrors.email) setFieldErrors((f) => ({ ...f, email: undefined }));
          }}
          error={fieldErrors.email}
          autoFocus
        />
        <TextField
          ref={passwordRef}
          label="Password"
          type={showPassword ? 'text' : 'password'}
          name="password"
          autoComplete="current-password"
          maxLength={LIMITS.passwordMax}
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            if (fieldErrors.password) setFieldErrors((f) => ({ ...f, password: undefined }));
          }}
          error={fieldErrors.password}
          trailing={
            <IconButton
              label={showPassword ? 'Hide password' : 'Show password'}
              icon={<IconEye size={20} />}
              size="sm"
              aria-pressed={showPassword}
              onClick={() => setShowPassword((s) => !s)}
            />
          }
        />
        <Button type="submit" variant="primary" size="lg" fullWidth loading={submitting} loadingText="Signing in…" className="mt-2">
          Sign in
        </Button>
      </form>
    </AuthLayout>
  );
}
