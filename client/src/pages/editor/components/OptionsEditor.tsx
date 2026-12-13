/**
 * OptionsEditor — the answers of one question (2–6).
 *  - Each row: colour/shape/letter chip, text with counter, correct marker, optional image + alt.
 *  - Correct marker: radio for single / true-false, checkbox for multi, hidden for polls.
 *  - True/false labels are fixed and cannot carry images (shared normalizeForType rules).
 */
import { LIMITS } from '../../../../../shared/constants.ts';
import type { QuestionOption } from '../../../../../shared/types.ts';
import { optionStyle } from '../../../game-ui/index.ts';
import { Button, cx, IconAlert, IconButton, IconCheck, IconPlus, IconTrash, TextField } from '../../../ui/index.ts';
import { newOption, type QuestionContent } from '../editorModel.ts';
import { ImageField } from './ImageField.tsx';

export interface OptionsEditorProps {
  quizId: string;
  idPrefix: string;
  content: QuestionContent;
  onEdit: (update: (c: QuestionContent) => QuestionContent) => void;
  /** Issue messages keyed by field ('options', 'options.0', …). */
  issues: Record<string, string[]>;
  /** Show field-level problems (after a publish attempt or once touched). */
  showIssues: boolean;
  onTouched: () => void;
  disabled?: boolean;
}

export function OptionsEditor({ quizId, idPrefix, content, onEdit, issues, showIssues, onTouched, disabled }: OptionsEditorProps) {
  const { type, options } = content;
  const trueFalse = type === 'truefalse';
  const poll = type === 'poll';
  const multi = type === 'multi';
  const canRemove = !trueFalse && options.length > LIMITS.minOptions;
  const canAdd = !trueFalse && options.length < LIMITS.maxOptions;
  const groupIssues = showIssues ? (issues.options ?? []) : [];

  const editOption = (id: string, patch: Partial<QuestionOption>) =>
    onEdit((c) => ({ ...c, options: c.options.map((o) => (o.id === id ? { ...o, ...patch } : o)) }));

  const setCorrect = (id: string, checked: boolean) =>
    onEdit((c) => ({
      ...c,
      options: c.options.map((o) => {
        if (c.type === 'multi') return o.id === id ? { ...o, isCorrect: checked } : o;
        return { ...o, isCorrect: o.id === id };
      }),
    }));

  const removeOption = (id: string) => onEdit((c) => ({ ...c, options: c.options.filter((o) => o.id !== id) }));
  const addOption = () => {
    onEdit((c) => (c.options.length >= LIMITS.maxOptions ? c : { ...c, options: [...c.options, newOption()] }));
    // Focus the new answer's text field once it renders.
    requestAnimationFrame(() => document.getElementById(`${idPrefix}-option-${options.length}`)?.focus());
  };

  const help = poll
    ? 'Polls have no right answer and award no points — everyone’s vote counts the same.'
    : trueFalse
      ? 'Pick whether the statement is true or false.'
      : multi
        ? 'Tick every correct answer. Players score only if they pick exactly those.'
        : 'Mark the one correct answer.';

  return (
    <fieldset className="flex flex-col gap-3" aria-describedby={`${idPrefix}-options-help${groupIssues.length ? ` ${idPrefix}-options-error` : ''}`}>
      <legend className="mb-1 text-sm font-semibold text-ink">Answers</legend>
      <p id={`${idPrefix}-options-help`} className="-mt-1 text-sm text-ink-muted">
        {help}
      </p>
      {groupIssues.length ? (
        <ul id={`${idPrefix}-options-error`} className="flex flex-col gap-1">
          {groupIssues.map((m) => (
            <li key={m} className="flex items-start gap-1.5 text-sm font-medium text-bad">
              <IconAlert size={16} className="mt-0.5 shrink-0" />
              {m}
            </li>
          ))}
        </ul>
      ) : null}

      <ol className="flex flex-col gap-3">
        {options.map((o, i) => {
          const s = optionStyle(i);
          const rowIssue = showIssues ? issues[`options.${i}`]?.[0] : undefined;
          return (
            <li
              key={o.id}
              className={cx(
                'flex flex-col gap-3 rounded-tile border-2 bg-surface p-3 transition-colors',
                o.isCorrect && !poll ? 'border-good bg-good-soft/40' : 'border-line',
              )}
            >
              <div className="flex items-start gap-3">
                <span
                  aria-hidden="true"
                  className={cx('mt-0.5 inline-flex h-11 w-14 shrink-0 items-center justify-center gap-1 rounded-control shadow-tile', s.tile)}
                >
                  <s.Icon size={20} />
                  <span className="scoreboard text-lg leading-none">{s.letter}</span>
                </span>

                {trueFalse ? (
                  <p className="flex min-h-12 flex-1 items-center text-[0.9375rem] font-semibold text-ink">
                    <span className="sr-only">Answer {s.letter}: </span>
                    {o.text}
                  </p>
                ) : (
                  <TextField
                    id={`${idPrefix}-option-${i}`}
                    className="min-w-0 flex-1"
                    label={`Answer ${s.letter}`}
                    hideLabel
                    placeholder={o.imageKey ? 'Text (optional with an image)' : `Answer ${s.letter}`}
                    value={o.text}
                    maxLength={LIMITS.optionText}
                    showCount
                    disabled={disabled}
                    error={rowIssue}
                    onBlur={onTouched}
                    onChange={(e) => editOption(o.id, { text: e.target.value })}
                  />
                )}

                {!poll ? (
                  <CorrectToggle
                    id={`${idPrefix}-correct-${i}`}
                    name={`${idPrefix}-correct`}
                    multi={multi}
                    checked={o.isCorrect}
                    letter={s.letter}
                    disabled={disabled}
                    onChange={(checked) => {
                      setCorrect(o.id, checked);
                      onTouched();
                    }}
                  />
                ) : null}

                {!trueFalse ? (
                  <IconButton
                    label={`Remove answer ${s.letter}`}
                    icon={<IconTrash size={18} />}
                    size="sm"
                    className="mt-0.5"
                    disabled={disabled || !canRemove}
                    title={canRemove ? `Remove answer ${s.letter}` : `A question needs at least ${LIMITS.minOptions} answers`}
                    onClick={() => removeOption(o.id)}
                  />
                ) : null}
              </div>

              {!trueFalse ? (
                <div className="pl-[4.25rem]">
                  <ImageField
                    quizId={quizId}
                    variant="compact"
                    label={`Image for answer ${s.letter}`}
                    imageKey={o.imageKey}
                    imageAlt={o.imageAlt}
                    disabled={disabled}
                    onImage={(key) => editOption(o.id, key ? { imageKey: key } : { imageKey: null, imageAlt: '' })}
                    onAlt={(alt) => editOption(o.id, { imageAlt: alt })}
                  />
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>

      {!trueFalse ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" icon={<IconPlus size={16} />} onClick={addOption} disabled={disabled || !canAdd}>
            Add answer
          </Button>
          <span className="text-sm text-ink-subtle">
            {options.length} of {LIMITS.maxOptions} answers
          </span>
        </div>
      ) : null}
    </fieldset>
  );
}

function CorrectToggle({
  id,
  name,
  multi,
  checked,
  letter,
  disabled,
  onChange,
}: {
  id: string;
  name: string;
  multi: boolean;
  checked: boolean;
  letter: string;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label
      className={cx(
        'mt-0.5 inline-flex h-11 shrink-0 cursor-pointer select-none items-center gap-1.5 rounded-control border-2 px-2.5 text-sm font-semibold transition-colors',
        'has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-cobalt',
        checked ? 'border-good bg-good text-white' : 'border-line-strong bg-surface text-ink-muted hover:border-stage-400 hover:text-ink',
        disabled && 'pointer-events-none opacity-55',
      )}
    >
      <input
        id={id}
        type={multi ? 'checkbox' : 'radio'}
        name={multi ? undefined : name}
        className="sr-only"
        checked={checked}
        disabled={disabled}
        aria-label={`Answer ${letter} is correct`}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span
        aria-hidden="true"
        className={cx(
          'inline-flex h-5 w-5 items-center justify-center border-2',
          multi ? 'rounded-md' : 'rounded-full',
          checked ? 'border-white bg-white text-good' : 'border-line-strong',
        )}
      >
        {checked ? <IconCheck size={13} strokeWidth={3.5} /> : null}
      </span>
      <span aria-hidden="true" className="hidden sm:inline">
        {checked ? 'Correct' : 'Correct?'}
      </span>
    </label>
  );
}
