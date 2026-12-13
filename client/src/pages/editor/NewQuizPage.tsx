/**
 * /quiz/new — creates an empty quiz (POST /api/quizzes) and replaces the URL with its editor.
 *
 * Exactly one quiz per visit: the request is memoised per router location key at module level,
 * so React StrictMode's double-invoked effects (and any remount) reuse the same promise,
 * while a later, separate visit to /quiz/new (new location key) creates a new quiz.
 */
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { QuizDraft } from '../../../../shared/types.ts';
import { apiPost, errorMessage } from '../../lib/api.ts';
import { AppShell, Button, ErrorState, PageLoader } from '../../ui/index.ts';

const inflight = new Map<string, Promise<QuizDraft>>();

function createOnce(key: string): Promise<QuizDraft> {
  let p = inflight.get(key);
  if (!p) {
    p = apiPost<{ quiz: QuizDraft }>('/api/quizzes', {}).then((res) => res.quiz);
    inflight.set(key, p);
    // A failed attempt must not be cached forever: allow "Try again" to create a new request.
    p.catch(() => inflight.delete(key));
  }
  return p;
}

export default function NewQuizPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    document.title = 'New quiz — Rally';
  }, []);

  useEffect(() => {
    let active = true;
    setError(null);
    createOnce(`${location.key}:${attempt}`)
      .then((quiz) => {
        if (active) navigate(`/quiz/${encodeURIComponent(quiz.id)}/edit`, { replace: true });
      })
      .catch((err: unknown) => {
        if (active) setError(errorMessage(err));
      });
    return () => {
      active = false;
    };
  }, [location.key, attempt, navigate]);

  if (error) {
    return (
      <AppShell>
        <ErrorState
          title="Couldn’t create the quiz"
          message={error}
          onRetry={() => setAttempt((a) => a + 1)}
          actions={
            <Button to="/dashboard" variant="ghost">
              Back to my quizzes
            </Button>
          }
        />
      </AppShell>
    );
  }

  return <PageLoader label="Creating your quiz…" tone="light" />;
}
