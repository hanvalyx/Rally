import { StrictMode, Suspense, lazy, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import './styles.css';
import { AuthProvider, RequireAuth } from './lib/auth.tsx';
import { initTheme, ThemeProvider } from './lib/theme.tsx';
import { PageLoader } from './ui/PageLoader.tsx';
import { RouteError } from './ui/RouteError.tsx';
import { ToastProvider } from './ui/Toast.tsx';

// Apply the saved theme to <html data-theme> (and the favicon) before React renders anything.
// The CSP forbids inline scripts, so this module is the earliest place to do it.
initTheme();

// Shell / auth / dashboard (design-system owner)
const HomePage = lazy(() => import('./pages/HomePage.tsx'));
const LoginPage = lazy(() => import('./pages/LoginPage.tsx'));
const RegisterPage = lazy(() => import('./pages/RegisterPage.tsx'));
const DashboardPage = lazy(() => import('./pages/DashboardPage.tsx'));
// Christmas cast editor (the host's two photo-faced characters)
const CastPage = lazy(() => import('./pages/cast/CastPage.tsx'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage.tsx'));
// Authoring & collaboration
const NewQuizPage = lazy(() => import('./pages/editor/NewQuizPage.tsx'));
const QuizEditorPage = lazy(() => import('./pages/editor/QuizEditorPage.tsx'));
const SharePage = lazy(() => import('./pages/editor/SharePage.tsx'));
const PreviewPage = lazy(() => import('./pages/editor/PreviewPage.tsx'));
const InviteRedeemPage = lazy(() => import('./pages/editor/InviteRedeemPage.tsx'));
// Live game
const HostSessionPage = lazy(() => import('./pages/game/HostSessionPage.tsx'));
const JoinPage = lazy(() => import('./pages/game/JoinPage.tsx'));
const DisplayPage = lazy(() => import('./pages/game/DisplayPage.tsx'));
const ResultsPage = lazy(() => import('./pages/game/ResultsPage.tsx'));

const page = (node: ReactNode) => <Suspense fallback={<PageLoader />}>{node}</Suspense>;
const authed = (node: ReactNode) => page(<RequireAuth fallback={<PageLoader />}>{node}</RequireAuth>);

const router = createBrowserRouter([
  {
    // Layout route: any render error or failed lazy chunk (e.g. after a redeploy) shows a
    // friendly screen (auto-reloads once for a new version) instead of the router's dev page.
    errorElement: <RouteError />,
    children: [
      { path: '/', element: page(<HomePage />) },
      { path: '/login', element: page(<LoginPage />) },
      { path: '/register', element: page(<RegisterPage />) },
      { path: '/dashboard', element: authed(<DashboardPage />) },
      { path: '/cast', element: authed(<CastPage />) },
      { path: '/quiz/new', element: authed(<NewQuizPage />) },
      { path: '/quiz/:quizId/edit', element: authed(<QuizEditorPage />) },
      { path: '/quiz/:quizId/share', element: authed(<SharePage />) },
      { path: '/quiz/:quizId/preview', element: authed(<PreviewPage />) },
      { path: '/invite/:token', element: authed(<InviteRedeemPage />) },
      { path: '/host/session/:sessionId', element: authed(<HostSessionPage />) },
      { path: '/join', element: page(<JoinPage />) },
      { path: '/join/:pin', element: page(<JoinPage />) },
      { path: '/display/:sessionId', element: page(<DisplayPage />) },
      { path: '/results/:sessionId', element: authed(<ResultsPage />) },
      { path: '*', element: page(<NotFoundPage />) },
    ],
  },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider>
      <AuthProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </AuthProvider>
    </ThemeProvider>
  </StrictMode>,
);
