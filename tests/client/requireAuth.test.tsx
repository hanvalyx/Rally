/**
 * RequireAuth mounted for real (react-dom/client on a tiny fake DOM, real AuthProvider and
 * memory router shaped like main.tsx, only `fetch` stubbed).
 *
 * React Router keeps the same RequireAuth instance when moving between signed-in routes, so
 * "this page was already showing" must be tracked per path: after the session expires the
 * open page stays mounted (unsaved work survives), but a newly opened signed-in route still
 * redirects to /login.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { act, Suspense, useEffect, type ReactNode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import type { PublicUser } from '../../shared/types.ts';
import { AuthProvider, RequireAuth, useAuth } from '../../client/src/lib/auth.tsx';
import { installFakeDom } from './fakeDom.ts';

const dom = installFakeDom();
const { createRoot } = await import('react-dom/client');

const alice: PublicUser = { id: 'u1', email: 'alice@x.test', displayName: 'Alice' };
let meStatus = 200;
vi.stubGlobal(
  'fetch',
  vi.fn(async (input: string | URL | Request) => {
    if (String(input) === '/api/auth/me') {
      return meStatus === 200
        ? Response.json({ user: alice })
        : Response.json({ error: { code: 'unauthorized', message: 'Please sign in' } }, { status: 401 });
    }
    return Response.json({ error: { code: 'not_found', message: 'Not found' } }, { status: 404 });
  }),
);

let auth: ReturnType<typeof useAuth> | null = null;
function Probe() {
  auth = useAuth();
  return null;
}

const mounts: Record<string, number> = {};
function Page({ name }: { name: string }) {
  useEffect(() => {
    mounts[name] = (mounts[name] ?? 0) + 1;
  }, [name]);
  return <p>{name} page</p>;
}

// Same element shape as main.tsx: pathless layout route → Suspense → RequireAuth → page.
const authed = (node: ReactNode) => (
  <Suspense fallback={<p>loading</p>}>
    <RequireAuth fallback={<p>checking</p>}>{node}</RequireAuth>
  </Suspense>
);

let unmount: (() => void) | null = null;

async function waitFor(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (cond()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
  }
  throw new Error(`timed out waiting for ${what}; showing "${dom.container.textContent}"`);
}

async function mount(initialPath: string) {
  const router = createMemoryRouter(
    [
      {
        children: [
          { path: '/dashboard', element: authed(<Page name="dashboard" />) },
          { path: '/results/:sessionId', element: authed(<Page name="results" />) },
          { path: '/login', element: <p>login page</p> },
        ],
      },
    ],
    { initialEntries: [initialPath] },
  );
  const root = createRoot(dom.container as unknown as Element);
  await act(async () => {
    root.render(
      <AuthProvider>
        <Probe />
        <RouterProvider router={router} />
      </AuthProvider>,
    );
  });
  unmount = () => act(() => root.unmount());
  return router;
}

const shown = () => dom.container.textContent;

async function expireSession(): Promise<void> {
  meStatus = 401;
  await act(async () => {
    await auth!.refresh();
  });
  expect(auth!.expired).toBe(true);
}

afterEach(() => {
  unmount?.();
  unmount = null;
  auth = null;
  meStatus = 200;
  for (const k of Object.keys(mounts)) delete mounts[k];
});

afterAll(() => {
  vi.unstubAllGlobals();
  dom.uninstall();
});

describe('RequireAuth across client-side navigation', () => {
  it('while signed in, moving between signed-in routes shows each page', async () => {
    const router = await mount('/dashboard');
    await waitFor(() => shown() === 'dashboard page', 'the dashboard');
    await act(async () => {
      await router.navigate('/results/s1');
    });
    await waitFor(() => shown() === 'results page', 'the results page');
    expect(router.state.location.pathname).toBe('/results/s1');
  });

  it('after the session expires the open page stays mounted, but a newly opened signed-in route redirects to /login', async () => {
    const router = await mount('/dashboard');
    await waitFor(() => shown() === 'dashboard page', 'the dashboard');

    await expireSession();
    expect(shown()).toBe('dashboard page');
    expect(mounts.dashboard).toBe(1); // not remounted: unsaved work would survive

    // Same RequireAuth instance (React Router reuses it), different path → must not render.
    await act(async () => {
      await router.navigate('/results/s1');
    });
    await waitFor(() => router.state.location.pathname === '/login', 'the sign-in redirect');
    expect(router.state.location.search).toBe('?next=%2Fresults%2Fs1');
    expect(shown()).toBe('login page');
    expect(mounts.results).toBeUndefined();
  });

  it('a query-string change on the open page after expiry keeps it mounted', async () => {
    const router = await mount('/dashboard');
    await waitFor(() => shown() === 'dashboard page', 'the dashboard');
    await expireSession();
    await act(async () => {
      await router.navigate('/dashboard?tab=shared');
    });
    expect(router.state.location.pathname).toBe('/dashboard');
    expect(shown()).toBe('dashboard page');
    expect(mounts.dashboard).toBe(1);
  });
});
