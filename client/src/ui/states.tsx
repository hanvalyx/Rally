/** EmptyState and ErrorState: every async view needs both (plus a loading state). */
import type { ReactNode } from 'react';
import { cx } from './cx.ts';
import { Button } from './Button.tsx';
import { IconAlert, IconRefresh } from './icons.tsx';

export interface EmptyStateProps {
  title: ReactNode;
  description?: ReactNode;
  /** Decorative illustration/icon shown above the title. */
  icon?: ReactNode;
  /** Primary call to action (e.g. <Button variant="primary" to="/quiz/new">Create quiz</Button>). */
  action?: ReactNode;
  /** Heading level for the title (default h2). */
  headingLevel?: 'h2' | 'h3';
  className?: string;
}

/** An empty screen is an invitation to act: say what goes here and offer the first step. */
export function EmptyState({ title, description, icon, action, headingLevel = 'h2', className }: EmptyStateProps) {
  const H = headingLevel;
  return (
    <div
      className={cx(
        'flex flex-col items-center gap-4 rounded-card border-2 border-dashed border-line-strong px-6 py-12 text-center',
        'stage:border-white/15',
        className,
      )}
    >
      {icon ? <div className="text-ink-subtle stage:text-stage-300">{icon}</div> : null}
      <div className="flex max-w-md flex-col gap-2">
        <H className="text-xl font-bold text-ink stage:text-white">{title}</H>
        {description ? <p className="text-[0.9375rem] text-ink-muted stage:text-stage-200">{description}</p> : null}
      </div>
      {action ? <div className="mt-2 flex flex-wrap justify-center gap-3">{action}</div> : null}
    </div>
  );
}

export interface ErrorStateProps {
  /** Short headline. Default: "Couldn't load this". */
  title?: ReactNode;
  /** What went wrong and how to fix it (e.g. errorMessage(err)). */
  message: ReactNode;
  /** Shows a retry button when provided. */
  onRetry?: () => void;
  retryLabel?: string;
  /** Disable/spin the retry button while a retry is in flight. */
  retrying?: boolean;
  /** Extra actions next to retry. */
  actions?: ReactNode;
  /** 'block' (default) is a padded panel; 'inline' is a compact banner for inside forms/cards. */
  variant?: 'block' | 'inline';
  className?: string;
}

/** Error with a way forward. Rendered with role="alert" so it is announced. */
export function ErrorState({
  title = "Couldn't load this",
  message,
  onRetry,
  retryLabel = 'Try again',
  retrying,
  actions,
  variant = 'block',
  className,
}: ErrorStateProps) {
  if (variant === 'inline') {
    return (
      <div
        role="alert"
        className={cx(
          'flex flex-wrap items-start gap-3 rounded-control border border-bad/30 bg-bad-soft p-3.5 text-bad',
          'stage:border-bad-bright/40 stage:bg-bad-bright/10 stage:text-bad-bright',
          className,
        )}
      >
        <IconAlert size={20} className="mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1 text-sm">
          <p className="font-semibold">{title}</p>
          <p className="text-ink stage:text-stage-100">{message}</p>
        </div>
        {onRetry ? (
          <Button size="sm" variant="secondary" onClick={onRetry} loading={retrying} icon={<IconRefresh size={16} />}>
            {retryLabel}
          </Button>
        ) : null}
        {actions}
      </div>
    );
  }
  return (
    <div
      role="alert"
      className={cx(
        'flex flex-col items-center gap-4 rounded-card border border-bad/25 bg-surface px-6 py-12 text-center',
        'stage:border-bad-bright/30 stage:bg-stage-800/80',
        className,
      )}
    >
      <span className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-bad-soft text-bad stage:bg-bad-bright/15 stage:text-bad-bright">
        <IconAlert size={24} />
      </span>
      <div className="flex max-w-md flex-col gap-2">
        <h2 className="text-xl font-bold text-ink stage:text-white">{title}</h2>
        <p className="text-[0.9375rem] text-ink-muted stage:text-stage-200">{message}</p>
      </div>
      {onRetry || actions ? (
        <div className="mt-2 flex flex-wrap justify-center gap-3">
          {onRetry ? (
            <Button variant="secondary" onClick={onRetry} loading={retrying} icon={<IconRefresh size={18} />}>
              {retryLabel}
            </Button>
          ) : null}
          {actions}
        </div>
      ) : null}
    </div>
  );
}
