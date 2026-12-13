/** Create a host/editor account; honours ?next= (e.g. coming from an invite link). */
import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { LIMITS } from '../../../shared/constants.ts';
import { registerSchema } from '../../../shared/validation.ts';
import type { PublicConfig } from '../../../shared/types.ts';
import { ApiError, apiGet, errorMessage } from '../lib/api.ts';
import { safeNext, useAuth } from '../lib/auth.tsx';
import { AuthLayout } from '../ui/AuthLayout.tsx';
import { Button, IconButton } from '../ui/Button.tsx';
import { TextField } from '../ui/fields.tsx';
import { IconAlert, IconEye } from '../ui/icons.tsx';
import { PageLoader } from '../ui/PageLoader.tsx';

type Field = 'signupCode' | 'displayName' | 'email' | 'password';
const FIELDS: readonly Field[] = ['signupCode', 'displayName', 'email', 'password'];

/** Server 400 details are [{ path, message }] (formatZodError). */
function fieldErrorsFromDetails(details: unknown): Partial<Record<Field, string>> {
  const out: Partial<Record<Field, string>> = {};
  if (!Array.isArray(details)) return out;
  for (const d of details) {
    if (d && typeof d === 'object' && 'path' in d && 'message' in d) {
      const key = String((d as { path: unknown }).path).split('.')[0] as Field;
      if (FIELDS.includes(key) && !out[key]) out[key] = String((d as { message: unknown }).message);
    }
  }
  return out;
}

export default function RegisterPage() {
  const { user, loading, expired, register } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const rawNext = params.get('next');
  const next = safeNext(rawNext);

  const [values, setValues] = useState<Record<Field, string>>({ signupCode: '', displayName: '', email: '', password: '' });
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<Field, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const refs: Record<Field, RefObject<HTMLInputElement | null>> = {
    signupCode: useRef<HTMLInputElement>(null),
    displayName: useRef<HTMLInputElement>(null),
    email: useRef<HTMLInputElement>(null),
    password: useRef<HTMLInputElement>(null),
  };
  const justRegistered = useRef(false);
  // Private servers (SIGNUP_CODE set) ask for a code. null = unknown yet; the server's 403
  // also reveals the field, so a failed /api/config request never blocks sign-up.
  const [codeRequired, setCodeRequired] = useState<boolean | null>(null);

  useEffect(() => {
    document.title = 'Create an account — Rally';
    let cancelled = false;
    apiGet<PublicConfig>('/api/config')
      .then((cfg) => {
        if (!cancelled) setCodeRequired(cfg.signupCodeRequired);
      })
      .catch(() => {
        /* unknown: the field appears if the server asks for it */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (loading) return <PageLoader tone="light" />;
  // Signed in (and the session is still valid): go straight to the destination.
  if (user && !expired && !justRegistered.current) return <Navigate to={next} replace />;

  function set(field: Field, value: string) {
    setValues((v) => ({ ...v, [field]: value }));
    if (fieldErrors[field]) setFieldErrors((f) => ({ ...f, [field]: undefined }));
  }

  function showErrors(errs: Partial<Record<Field, string>>) {
    setFieldErrors(errs);
    const first = FIELDS.find((f) => errs[f]);
    if (first) refs[first].current?.focus();
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    const parsed = registerSchema.safeParse(values);
    if (!parsed.success) {
      const errs: Partial<Record<Field, string>> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0] as Field;
        if (FIELDS.includes(key) && !errs[key]) errs[key] = issue.message;
      }
      if (!values.displayName.trim()) errs.displayName = 'Enter your name';
      if (!values.email.trim()) errs.email = 'Enter your email address';
      if (codeRequired && !values.signupCode.trim()) errs.signupCode = 'Enter the sign-up code';
      showErrors(errs);
      return;
    }
    if (codeRequired && !values.signupCode.trim()) {
      showErrors({ signupCode: 'Enter the sign-up code' });
      return;
    }
    setFieldErrors({});
    setSubmitting(true);
    try {
      justRegistered.current = true;
      await register(parsed.data.email, parsed.data.password, parsed.data.displayName, values.signupCode.trim() || undefined);
      navigate(next, { replace: true });
    } catch (err) {
      justRegistered.current = false;
      setSubmitting(false);
      if (err instanceof ApiError && err.code === 'signup_code_invalid') {
        setCodeRequired(true);
        showErrors({ signupCode: err.message });
      } else if (err instanceof ApiError && err.status === 409) {
        showErrors({ email: 'An account with this email already exists. Sign in instead.' });
      } else if (err instanceof ApiError && err.status === 400) {
        const errs = fieldErrorsFromDetails(err.details);
        if (Object.keys(errs).length > 0) showErrors(errs);
        else setFormError(err.message);
      } else {
        setFormError(errorMessage(err));
      }
    }
  }

  const loginHref = rawNext ? `/login?next=${encodeURIComponent(next)}` : '/login';

  return (
    <AuthLayout
      title="Create your account"
      description="You need an account to write and host quizzes. Players join without one."
      footer={
        <p>
          Already have an account?{' '}
          <Link to={loginHref} className="font-semibold text-cobalt-strong underline underline-offset-4 hover:text-ink">
            Sign in
          </Link>
        </p>
      }
    >
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
        {formError ? (
          <div role="alert" className="flex items-start gap-2.5 rounded-control border border-bad/30 bg-bad-soft p-3.5 text-sm font-medium text-bad">
            <IconAlert size={18} className="mt-px shrink-0" />
            <p>{formError}</p>
          </div>
        ) : null}
        {codeRequired ? (
          <TextField
            ref={refs.signupCode}
            label="Sign-up code"
            hint="This Rally server is private. Ask the person who runs it for the code."
            name="signup-code"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            maxLength={200}
            value={values.signupCode}
            onChange={(e) => set('signupCode', e.target.value)}
            error={fieldErrors.signupCode}
          />
        ) : null}
        <TextField
          ref={refs.displayName}
          label="Your name"
          hint="Collaborators see this next to your edits."
          name="name"
          autoComplete="name"
          maxLength={LIMITS.displayName}
          value={values.displayName}
          onChange={(e) => set('displayName', e.target.value)}
          error={fieldErrors.displayName}
          autoFocus
        />
        <TextField
          ref={refs.email}
          label="Email"
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          maxLength={LIMITS.emailMax}
          value={values.email}
          onChange={(e) => set('email', e.target.value)}
          error={fieldErrors.email}
        />
        <TextField
          ref={refs.password}
          label="Password"
          hint={`At least ${LIMITS.passwordMin} characters.`}
          type={showPassword ? 'text' : 'password'}
          name="new-password"
          autoComplete="new-password"
          maxLength={LIMITS.passwordMax}
          value={values.password}
          onChange={(e) => set('password', e.target.value)}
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
        <Button type="submit" variant="primary" size="lg" fullWidth loading={submitting} loadingText="Creating account…" className="mt-2">
          Create account
        </Button>
      </form>
    </AuthLayout>
  );
}
