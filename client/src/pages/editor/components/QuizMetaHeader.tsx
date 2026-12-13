/**
 * Inline-editable quiz title (h1 look) and description. They look like text until hovered
 * or focused; edits autosave through the sync engine (PATCH with baseRevision).
 */
import { useLayoutEffect, useRef } from 'react';
import { LIMITS } from '../../../../../shared/constants.ts';
import { cx, IconAlert } from '../../../ui/index.ts';
import type { MetaView } from '../syncEngine.ts';

export const TITLE_INPUT_ID = 'quiz-title-input';

export interface QuizMetaHeaderProps {
  meta: MetaView;
  onChange: (patch: { title?: string; description?: string }) => void;
  /** Show the "needs a title" problem (after a publish attempt). */
  revealIssues: boolean;
  disabled?: boolean;
}

const EDITABLE =
  'w-full rounded-control border-2 border-transparent bg-transparent px-2 -mx-2 transition-colors ' +
  'hover:border-line focus:border-ink focus:bg-surface disabled:hover:border-transparent placeholder:text-ink-subtle';

export function QuizMetaHeader({ meta, onChange, revealIssues, disabled }: QuizMetaHeaderProps) {
  const descRef = useRef<HTMLTextAreaElement>(null);

  // Auto-grow the description to fit its content.
  useLayoutEffect(() => {
    const el = descRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [meta.description]);

  const missingTitle = !meta.title.trim();

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <label htmlFor={TITLE_INPUT_ID} className="sr-only">
        Quiz title
      </label>
      <input
        id={TITLE_INPUT_ID}
        value={meta.title}
        maxLength={LIMITS.quizTitle}
        placeholder="Untitled quiz"
        disabled={disabled}
        aria-invalid={revealIssues && missingTitle ? true : undefined}
        aria-describedby={revealIssues && missingTitle ? `${TITLE_INPUT_ID}-error` : undefined}
        onChange={(e) => onChange({ title: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            descRef.current?.focus();
          }
        }}
        className={cx(EDITABLE, 'h-14 font-display text-[1.75rem] font-bold leading-tight sm:text-[2.25rem]')}
      />
      {revealIssues && missingTitle ? (
        <p id={`${TITLE_INPUT_ID}-error`} className="flex items-center gap-1.5 text-sm font-medium text-bad">
          <IconAlert size={16} /> Give the quiz a title before publishing.
        </p>
      ) : null}
      <label htmlFor="quiz-description-input" className="sr-only">
        Quiz description
      </label>
      <textarea
        id="quiz-description-input"
        ref={descRef}
        rows={1}
        value={meta.description}
        maxLength={LIMITS.quizDescription}
        placeholder="Add a short description (optional)"
        disabled={disabled}
        onChange={(e) => onChange({ description: e.target.value })}
        className={cx(EDITABLE, 'min-h-10 resize-none overflow-hidden py-1.5 text-base text-ink-muted focus:text-ink')}
      />
    </div>
  );
}
