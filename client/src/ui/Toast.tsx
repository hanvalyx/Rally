/**
 * Toast notifications.
 *   <ToastProvider> wraps the app (see main.tsx).
 *   const toast = useToast();
 *   toast.success('Quiz duplicated');
 *   toast.error('Could not delete the quiz', { title: 'Delete failed' });
 *   toast.show({ message: 'Link copied', tone: 'info', durationMs: 3000 });
 *
 * Info/success toasts go to a polite live region; errors/warnings to an assertive one.
 * Auto-dismiss pauses while hovered or focused. Pass durationMs: null for sticky toasts.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cx } from './cx.ts';
import { IconAlert, IconCheck, IconInfo, IconX } from './icons.tsx';

export type ToastTone = 'info' | 'success' | 'warning' | 'error';

export interface ToastOptions {
  message: ReactNode;
  title?: ReactNode;
  tone?: ToastTone;
  /** ms before auto-dismiss; null = stays until dismissed. Default 5000 (errors 8000). */
  durationMs?: number | null;
  /** Optional action button inside the toast. */
  action?: { label: string; onClick: () => void };
}

interface ToastItem extends Required<Pick<ToastOptions, 'tone'>> {
  id: string;
  message: ReactNode;
  title?: ReactNode;
  durationMs: number | null;
  action?: ToastOptions['action'];
}

export interface ToastApi {
  /** Show a toast; returns its id. A string is shorthand for { message }. */
  show(options: ToastOptions | string): string;
  success(message: ReactNode, options?: Omit<ToastOptions, 'message' | 'tone'>): string;
  error(message: ReactNode, options?: Omit<ToastOptions, 'message' | 'tone'>): string;
  info(message: ReactNode, options?: Omit<ToastOptions, 'message' | 'tone'>): string;
  warning(message: ReactNode, options?: Omit<ToastOptions, 'message' | 'tone'>): string;
  dismiss(id: string): void;
}

const ToastContext = createContext<ToastApi | null>(null);
const MAX_VISIBLE = 4;
let seq = 0;

/**
 * Keep at most MAX_VISIBLE toasts by evicting the OLDEST auto-dismissing ones first.
 * Sticky toasts (durationMs: null) carry actions the user still has to take (e.g. "Restore my
 * version"), so they are never pushed out by routine notices. Exported for tests.
 */
export function capToasts<T extends { durationMs: number | null }>(list: T[]): T[] {
  const out = [...list];
  while (out.length > MAX_VISIBLE) {
    const evict = out.findIndex((t) => t.durationMs !== null);
    if (evict === -1) out.shift(); // only sticky toasts left: drop the oldest of them
    else out.splice(evict, 1);
  }
  return out;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setToasts((list) => list.filter((t) => t.id !== id));
  }, []);

  const show = useCallback((input: ToastOptions | string) => {
    const opts: ToastOptions = typeof input === 'string' ? { message: input } : input;
    const tone = opts.tone ?? 'info';
    const id = `t${++seq}`;
    const durationMs = opts.durationMs === undefined ? (tone === 'error' ? 8000 : 5000) : opts.durationMs;
    setToasts((list) => capToasts([...list, { id, tone, message: opts.message, title: opts.title, durationMs, action: opts.action }]));
    return id;
  }, []);

  const api = useMemo<ToastApi>(
    () => ({
      show,
      dismiss,
      success: (message, o) => show({ ...o, message, tone: 'success' }),
      error: (message, o) => show({ ...o, message, tone: 'error' }),
      info: (message, o) => show({ ...o, message, tone: 'info' }),
      warning: (message, o) => show({ ...o, message, tone: 'warning' }),
    }),
    [show, dismiss],
  );

  const polite = toasts.filter((t) => t.tone === 'info' || t.tone === 'success');
  const assertive = toasts.filter((t) => t.tone === 'error' || t.tone === 'warning');

  return (
    <ToastContext.Provider value={api}>
      {children}
      {typeof document !== 'undefined'
        ? createPortal(
            <div className="on-light pointer-events-none fixed inset-x-0 bottom-0 z-[60] flex flex-col items-center gap-2 p-4 sm:items-end sm:p-6">
              {/* Live regions exist up-front so additions are announced. */}
              <div aria-live="assertive" aria-relevant="additions" className="flex w-full flex-col items-center gap-2 sm:items-end">
                {assertive.map((t) => (
                  <ToastCard key={t.id} toast={t} onDismiss={dismiss} />
                ))}
              </div>
              <div aria-live="polite" aria-relevant="additions" className="flex w-full flex-col items-center gap-2 sm:items-end">
                {polite.map((t) => (
                  <ToastCard key={t.id} toast={t} onDismiss={dismiss} />
                ))}
              </div>
            </div>,
            document.body,
          )
        : null}
    </ToastContext.Provider>
  );
}

const TONE_ICON: Record<ToastTone, ReactNode> = {
  info: <IconInfo size={20} />,
  success: <IconCheck size={20} strokeWidth={2.5} />,
  warning: <IconAlert size={20} />,
  error: <IconAlert size={20} />,
};
const TONE_CLASS: Record<ToastTone, string> = {
  info: 'text-stage-200',
  success: 'text-good-bright',
  warning: 'text-flare',
  error: 'text-bad-bright',
};
const TONE_LABEL: Record<ToastTone, string> = { info: 'Info', success: 'Done', warning: 'Warning', error: 'Error' };

function ToastCard({ toast, onDismiss }: { toast: ToastItem; onDismiss: (id: string) => void }) {
  const [paused, setPaused] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (toast.durationMs === null || paused) return;
    timer.current = window.setTimeout(() => onDismiss(toast.id), toast.durationMs);
    return () => window.clearTimeout(timer.current);
  }, [toast.id, toast.durationMs, paused, onDismiss]);

  return (
    <div
      className={cx(
        'pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-2xl bg-ink p-4 text-white shadow-pop ring-1 ring-white/15',
        'motion-safe:animate-slide-up',
      )}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <span className={cx('mt-0.5 shrink-0', TONE_CLASS[toast.tone])}>
        {TONE_ICON[toast.tone]}
        <span className="sr-only">{TONE_LABEL[toast.tone]}:</span>
      </span>
      <div className="min-w-0 flex-1 text-sm">
        {toast.title ? <p className="font-semibold">{toast.title}</p> : null}
        <div className={toast.title ? 'text-stage-200' : 'font-medium'}>{toast.message}</div>
        {toast.action ? (
          <button
            type="button"
            onClick={() => {
              toast.action?.onClick();
              onDismiss(toast.id);
            }}
            className="mt-2 inline-flex min-h-10 items-center rounded-lg px-1 font-semibold text-flare underline underline-offset-4 hover:text-white"
          >
            {toast.action.label}
          </button>
        ) : null}
      </div>
      <button
        type="button"
        onClick={() => onDismiss(toast.id)}
        aria-label="Dismiss notification"
        className="-m-1.5 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-stage-200 hover:bg-white/10 hover:text-white focus-visible:outline-flare"
      >
        <IconX size={18} />
      </button>
    </div>
  );
}

/** Access the toast API. Must be inside <ToastProvider>. */
export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside <ToastProvider>');
  return ctx;
}
