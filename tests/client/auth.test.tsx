/**
 * FE-6 / FE-8: client auth state.
 *  - Only a 401 from /api/auth/me means "signed out"; a network error or 5xx keeps the user
 *    and never redirects to /login.
 *  - A session that ends while a page is open is flagged `expired`: the open page stays
 *    mounted, and the sign-in page shows its form instead of bouncing back to `next`.
 */
import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { createMemoryRouter, RouterProvider } from 'react-router';
import type { PublicUser } from '../../shared/types.ts';
import { ApiError } from '../../client/src/lib/api.ts';
import {
  authReducer,
  INITIAL_AUTH,
  loginHref,
  meFailure,
  requireAuthDecision,
  type AuthSnapshot,
} from '../../client/src/lib/auth.tsx';

const alice: PublicUser = { id: 'u1', email: 'alice@x.test', displayName: 'Alice' };
const signedIn: AuthSnapshot = { user: alice, loading: false, expired: false, error: null };

describe('authReducer + meFailure', () => {
  it('401 from /me = signed out', () => {
    expect(meFailure(new ApiError(401, 'unauthorized', 'Sign in'))).toEqual({ type: 'me_unauthorized' });
    expect(authReducer(INITIAL_AUTH, { type: 'me_unauthorized' })).toEqual({ user: null, loading: false, expired: false, error: null });
  });

  it('a network error or 5xx is NOT treated as signed out: the known user is kept', () => {
    for (const err of [new ApiError(0, 'network', 'Network error'), new ApiError(503, 'http_error', 'Unavailable'), new TypeError('x')]) {
      const event = meFailure(err);
      expect(event.type).toBe('me_failed');
      const next = authReducer(signedIn, event);
      expect(next.user).toEqual(alice);
      expect(next.expired).toBe(false);
      expect(next.error).toBeTruthy();
    }
  });

  it('a session that ends while signed in keeps the identity but flags it expired', () => {
    const next = authReducer(signedIn, { type: 'me_unauthorized' });
    expect(next).toEqual({ user: alice, loading: false, expired: true, error: null });
  });

  it('signing in again clears expired; signing out clears the user', () => {
    const expired = authReducer(signedIn, { type: 'me_unauthorized' });
    expect(authReducer(expired, { type: 'signed_in', user: alice })).toEqual(signedIn);
    expect(authReducer(signedIn, { type: 'signed_out' })).toEqual({ user: null, loading: false, expired: false, error: null });
  });
});

describe('RequireAuth decision', () => {
  it('waits while the first /me is in flight', () => {
    expect(requireAuthDecision(INITIAL_AUTH, null, '/dashboard')).toBe('wait');
  });

  it('/me unreachable on load → a "Can\'t reach Rally" screen, not a sign-in redirect', () => {
    const state = authReducer(INITIAL_AUTH, meFailure(new ApiError(0, 'network', 'Network error')));
    expect(requireAuthDecision(state, null, '/dashboard')).toBe('unreachable');
  });

  it('signed out → redirect to /login', () => {
    expect(requireAuthDecision(authReducer(INITIAL_AUTH, { type: 'me_unauthorized' }), null, '/dashboard')).toBe('redirect');
  });

  it('an open page survives its session expiring; a newly opened route redirects', () => {
    const expired = authReducer(signedIn, { type: 'me_unauthorized' });
    expect(requireAuthDecision(expired, '/dashboard', '/dashboard')).toBe('render');
    expect(requireAuthDecision(expired, null, '/dashboard')).toBe('redirect');
  });

  it('the same guard moving to another signed-in path after expiry redirects (React Router reuses the instance)', () => {
    const expired = authReducer(signedIn, { type: 'me_unauthorized' });
    // The guard showed the dashboard; a client-side navigation to /results/:id keeps that instance.
    expect(requireAuthDecision(expired, '/dashboard', '/results/s1')).toBe('redirect');
    // While signed in, moving between routes renders as usual.
    expect(requireAuthDecision(signedIn, '/dashboard', '/results/s1')).toBe('render');
  });

  it('a network blip while signed in keeps rendering the page', () => {
    expect(requireAuthDecision(authReducer(signedIn, { type: 'me_failed', message: 'x' }), '/dashboard', '/dashboard')).toBe('render');
  });

  it('loginHref carries the return path and the re-check flag', () => {
    expect(loginHref('/host/session/abc')).toBe('/login?next=%2Fhost%2Fsession%2Fabc');
    expect(loginHref('/host/session/abc', { reauth: true })).toBe('/login?next=%2Fhost%2Fsession%2Fabc&reauth=1');
  });
});

// --- LoginPage with a mocked auth state ------------------------------------------------

const holder = vi.hoisted(() => ({ auth: null as unknown }));
vi.mock('../../client/src/lib/auth.tsx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../client/src/lib/auth.tsx')>();
  return { ...actual, useAuth: () => holder.auth };
});
const { default: LoginPage } = await import('../../client/src/pages/LoginPage.tsx');

function renderLogin(state: AuthSnapshot, path = '/login?next=%2Fhost%2Fsession%2Fabc'): string {
  holder.auth = { ...state, login: vi.fn(), register: vi.fn(), logout: vi.fn(), refresh: vi.fn(async () => undefined) };
  const router = createMemoryRouter(
    [
      { path: '/login', element: <LoginPage /> },
      { path: '*', element: <p>destination</p> },
    ],
    { initialEntries: [path] },
  );
  return renderToString(<RouterProvider router={router} />);
}

describe('LoginPage', () => {
  it('a valid session goes straight to `next` (no form)', () => {
    expect(renderLogin(signedIn)).not.toContain('type="password"');
  });

  it('an expired session shows the sign-in form instead of bouncing back (no redirect loop)', () => {
    const html = renderLogin(authReducer(signedIn, { type: 'me_unauthorized' }));
    expect(html).toContain('type="password"');
    expect(html).toContain('You were signed out');
  });

  it('?reauth=1 re-checks the session before deciding (shows a loader first, never a redirect)', () => {
    const html = renderLogin(signedIn, '/login?next=%2Fhost%2Fsession%2Fabc&reauth=1');
    expect(html).not.toContain('type="password"');
    expect(html).toContain('role="status"');
  });
});
