/**
 * Client auth state.
 *
 * - GET /api/auth/me decides who is signed in. Only a 401 means "signed out"; a network error
 *   or 5xx keeps whatever we knew (`error` is set and /me is retried with a backoff), so a
 *   server blip never bounces a host to the sign-in page.
 * - The session is re-checked when the tab regains focus, when another tab signs in or out
 *   (localStorage broadcast), and when anything dispatches AUTH_INVALID_EVENT (e.g. a 401).
 * - If the session ends while a page is open (signed out in another tab, expiry), `user`
 *   keeps the identity this tab had and `expired` turns true: open pages stay mounted (and
 *   keep unsaved work), the sign-in page shows its form instead of bouncing back, and any
 *   newly opened signed-in route redirects to /login.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import type { PublicUser } from '../../../shared/types.ts';
import { ApiError, apiGet, apiPost, errorMessage } from './api.ts';
import { ErrorState } from '../ui/states.tsx';

// ---------------------------------------------------------------------------
// State (pure, exported for tests)
// ---------------------------------------------------------------------------

export interface AuthSnapshot {
  /** Signed-in user (or, when `expired`, the user this tab was signed in as). */
  user: PublicUser | null;
  /** True until the first /me answer (signed in or signed out) arrives. */
  loading: boolean;
  /** The server says the session ended (another tab signed out, expiry) while this tab had a user. */
  expired: boolean;
  /** /me failed for a reason other than 401 (network, 5xx); it is retried automatically. */
  error: string | null;
}

export type AuthEvent =
  | { type: 'me'; user: PublicUser }
  | { type: 'me_unauthorized' }
  | { type: 'me_failed'; message: string }
  | { type: 'signed_in'; user: PublicUser }
  | { type: 'signed_out' };

export const INITIAL_AUTH: AuthSnapshot = { user: null, loading: true, expired: false, error: null };

export function authReducer(state: AuthSnapshot, event: AuthEvent): AuthSnapshot {
  switch (event.type) {
    case 'me':
    case 'signed_in':
      return { user: event.user, loading: false, expired: false, error: null };
    case 'me_unauthorized':
      // Signed out on the server. A tab that had a user keeps it, flagged, so open pages survive.
      return { ...state, loading: false, expired: state.user !== null, error: null };
    case 'me_failed':
      // Network error / 5xx: we don't know, so keep what we had (and retry).
      return { ...state, loading: false, error: event.message };
    case 'signed_out':
      return { user: null, loading: false, expired: false, error: null };
    default:
      return state;
  }
}

/** Classify a failed /api/auth/me: only a 401 means signed out. */
export function meFailure(err: unknown): AuthEvent {
  return err instanceof ApiError && err.status === 401 ? { type: 'me_unauthorized' } : { type: 'me_failed', message: errorMessage(err) };
}

export type RequireAuthDecision = 'wait' | 'render' | 'unreachable' | 'redirect';

/**
 * What a signed-in-only route shows at `pathname`. `shownPath` = the path whose page this
 * guard last showed: a page that was already showing stays mounted when the session expires
 * (so unsaved work isn't lost), while navigating to any other path redirects to /login.
 * It is a path, not a flag, because React Router reuses one guard instance across routes.
 */
export function requireAuthDecision(state: AuthSnapshot, shownPath: string | null, pathname: string): RequireAuthDecision {
  if (state.loading) return 'wait';
  if (state.user && (!state.expired || shownPath === pathname)) return 'render';
  if (!state.user && state.error) return 'unreachable';
  return 'redirect';
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

interface AuthState extends AuthSnapshot {
  login(email: string, password: string): Promise<PublicUser>;
  /** `signupCode` is only needed when the server requires one (PublicConfig.signupCodeRequired). */
  register(email: string, password: string, displayName: string, signupCode?: string): Promise<PublicUser>;
  logout(): Promise<void>;
  /** Re-check the session with the server (concurrent calls share one request). */
  refresh(): Promise<void>;
}

/**
 * Window event anyone can dispatch when the server answered 401 (e.g. api.ts for non-auth
 * routes, or a socket 'unauthorized' ack) so the session is re-checked.
 */
export const AUTH_INVALID_EVENT = 'rally:unauthorized';
/** Minimum gap between AUTH_INVALID_EVENT-triggered re-checks. */
const INVALID_RECHECK_MS = 1000;
/** localStorage key written on sign-in / sign-out so other tabs re-check. */
const AUTH_BROADCAST_KEY = 'rally:auth-changed';
/** Minimum gap between focus-triggered re-checks. */
const FOCUS_RECHECK_MS = 3000;

function broadcastAuthChange(): void {
  try {
    window.localStorage.setItem(AUTH_BROADCAST_KEY, String(Date.now()));
  } catch {
    /* storage unavailable (private mode): other tabs re-check on focus instead */
  }
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(authReducer, INITIAL_AUTH);
  // Bumped by login/register/logout so a /me answer that started earlier can't overwrite them.
  const seqRef = useRef(0);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const lastCheckRef = useRef(0);

  const refresh = useCallback((): Promise<void> => {
    if (inFlightRef.current) return inFlightRef.current;
    const seq = seqRef.current;
    lastCheckRef.current = Date.now();
    const run = (async () => {
      let event: AuthEvent;
      try {
        const res = await apiGet<{ user: PublicUser }>('/api/auth/me');
        event = { type: 'me', user: res.user };
      } catch (err) {
        event = meFailure(err);
      }
      inFlightRef.current = null;
      if (seq === seqRef.current) dispatch(event);
    })();
    inFlightRef.current = run;
    return run;
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Re-check when the tab comes back, when another tab signs in/out, or on a reported 401.
  useEffect(() => {
    const onFocus = () => {
      if (document.visibilityState === 'hidden') return;
      if (Date.now() - lastCheckRef.current < FOCUS_RECHECK_MS) return;
      void refresh();
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === AUTH_BROADCAST_KEY) void refresh();
    };
    // Throttled too, so a 401 from /me itself can never turn into a request loop.
    const onInvalid = () => {
      if (Date.now() - lastCheckRef.current < INVALID_RECHECK_MS) return;
      void refresh();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    window.addEventListener('storage', onStorage);
    window.addEventListener(AUTH_INVALID_EVENT, onInvalid);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(AUTH_INVALID_EVENT, onInvalid);
    };
  }, [refresh]);

  // /me could not be answered and we don't know who this is: retry with a backoff.
  // (Depends on `state`: every failed attempt yields a new state object, which schedules the next.)
  const retryCountRef = useRef(0);
  useEffect(() => {
    if (!state.error || state.user) {
      retryCountRef.current = 0;
      return;
    }
    const delay = Math.min(30_000, 2000 * 2 ** retryCountRef.current);
    retryCountRef.current += 1;
    const timer = window.setTimeout(() => void refresh(), delay);
    return () => window.clearTimeout(timer);
  }, [state, refresh]);

  const signedIn = useCallback((user: PublicUser) => {
    seqRef.current += 1;
    dispatch({ type: 'signed_in', user });
    broadcastAuthChange();
    return user;
  }, []);

  const login = useCallback(
    async (email: string, password: string) => {
      const res = await apiPost<{ user: PublicUser }>('/api/auth/login', { email, password });
      return signedIn(res.user);
    },
    [signedIn],
  );

  const register = useCallback(
    async (email: string, password: string, displayName: string, signupCode?: string) => {
      const body = signupCode ? { email, password, displayName, signupCode } : { email, password, displayName };
      const res = await apiPost<{ user: PublicUser }>('/api/auth/register', body);
      return signedIn(res.user);
    },
    [signedIn],
  );

  const logout = useCallback(async () => {
    try {
      await apiPost('/api/auth/logout');
    } catch (err) {
      // Already signed out on the server: that's the outcome we wanted.
      if (!(err instanceof ApiError && err.status === 401)) throw err;
    } finally {
      seqRef.current += 1;
      dispatch({ type: 'signed_out' });
      broadcastAuthChange();
    }
  }, []);

  const value = useMemo(() => ({ ...state, login, register, logout, refresh }), [state, login, register, logout, refresh]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

/** /login?next=<path> (optionally forcing a fresh session check on arrival). */
export function loginHref(path: string, opts: { reauth?: boolean } = {}): string {
  return `/login?next=${encodeURIComponent(path)}${opts.reauth ? '&reauth=1' : ''}`;
}

/**
 * Redirects to /login?next=<current path> when signed out.
 * - /me unreachable (network / 5xx) and nobody known yet: a "Can't reach Rally" screen with
 *   Try again (also retried automatically) instead of a sign-in redirect.
 * - The session ended while this page was showing (`expired`): the page stays mounted so
 *   unsaved work survives; it handles its own 401s and offers "Sign in again". Navigating
 *   to another signed-in path after that redirects to /login.
 */
export function RequireAuth({ children, fallback }: { children: ReactNode; fallback?: ReactNode }) {
  const auth = useAuth();
  const location = useLocation();
  // Path whose page this guard has shown (committed). React Router keeps the same RequireAuth
  // instance when moving between signed-in routes (same element type and position), so a
  // plain "shown" flag would let a newly opened route render after the session expired.
  const shownPathRef = useRef<string | null>(null);
  const [retrying, setRetrying] = useState(false);

  const decision = requireAuthDecision(auth, shownPathRef.current, location.pathname);
  // Recorded after commit, so a navigation render that is suspended or discarded (lazy page
  // still loading) can't mark a path as shown while the previous page is still on screen.
  useEffect(() => {
    if (decision === 'render') shownPathRef.current = location.pathname;
  }, [decision, location.pathname]);

  if (decision === 'wait') return <>{fallback ?? null}</>;
  if (decision === 'render') return <>{children}</>;
  if (decision === 'unreachable') {
    return (
      <div className="grid min-h-dvh place-items-center bg-paper p-6">
        <ErrorState
          className="w-full max-w-lg"
          title="Can't reach Rally right now"
          message="We couldn't check your sign-in because the server or your connection isn't responding. We'll keep trying automatically."
          onRetry={() => {
            setRetrying(true);
            void auth.refresh().finally(() => setRetrying(false));
          }}
          retrying={retrying}
        />
      </div>
    );
  }
  return <Navigate to={loginHref(location.pathname + location.search)} replace />;
}

/** Only allow same-site relative redirect targets (prevents open redirects via ?next=). */
export function safeNext(raw: string | null, fallback = '/dashboard'): string {
  if (!raw) return fallback;
  return raw.startsWith('/') && !raw.startsWith('//') && !raw.startsWith('/\\') ? raw : fallback;
}
