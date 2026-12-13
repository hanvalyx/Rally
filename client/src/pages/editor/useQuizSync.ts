/**
 * useQuizSync — React binding for QuizSyncEngine (collaborative editing of one quiz).
 *
 *   const { engine, snapshot } = useQuizSync(quizId);
 *   engine?.editQuestion(id, (c) => ({ ...c, prompt }));
 *
 * - One engine per (quiz, user); StrictMode's double effect creates and stops a throwaway one.
 * - Engine notices become toasts.
 * - Warns on tab close while anything is unsaved; retries immediately when the browser comes online.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useAuth } from '../../lib/auth.tsx';
import { useToast, type ToastApi } from '../../ui/index.ts';
import { QuizSyncEngine, type SyncNotice, type SyncSnapshot } from './syncEngine.ts';

const noopSubscribe = () => () => undefined;
const getNull = () => null;

function showNotice(toast: ToastApi, n: SyncNotice): void {
  toast.show({
    message: n.message,
    title: n.title,
    tone: n.tone,
    action: n.action,
    durationMs: n.sticky ? null : undefined,
  });
}

export interface QuizSync {
  engine: QuizSyncEngine | null;
  snapshot: SyncSnapshot | null;
}

export function useQuizSync(quizId: string | undefined): QuizSync {
  const { user } = useAuth();
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const [engine, setEngine] = useState<QuizSyncEngine | null>(null);
  const userId = user?.id;

  useEffect(() => {
    if (!quizId || !userId) return;
    const e = new QuizSyncEngine(quizId, userId, (n) => showNotice(toastRef.current, n));
    setEngine(e);
    e.start();
    return () => {
      e.stop();
      setEngine((current) => (current === e ? null : current));
    };
  }, [quizId, userId]);

  const getSnapshot = engine ? engine.getSnapshot : getNull;
  const snapshot = useSyncExternalStore<SyncSnapshot | null>(engine ? engine.subscribe : noopSubscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    if (!engine) return;
    const onOnline = () => engine.retryAllNow();
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!engine.hasUnsavedChanges()) return;
      e.preventDefault();
      // Legacy browsers need returnValue set to show the prompt.
      e.returnValue = '';
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [engine]);

  return { engine, snapshot };
}
