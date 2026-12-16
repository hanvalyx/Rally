/**
 * QuestionEditor — form for the selected question.
 *   type · timer · points → prompt (with counter) → image + alt text → answers → explanation
 * Edits are applied through `onEdit` with functional updates; QuizSyncEngine autosaves them.
 * Field problems from validateQuestionForPublish appear once a field is touched or after
 * a publish attempt; a checklist at the top always shows what's left before publishing.
 */
import { useEffect, useMemo, useState } from 'react';
import { DURATION_PRESETS_SEC, LIMITS, POINTS_PRESETS } from '../../../../../shared/constants.ts';
import type { QuestionType } from '../../../../../shared/types.ts';
import { QUESTION_TYPE_HINTS, QUESTION_TYPE_LABELS } from '../../../game-ui/index.ts';
import { AvatarStack, Badge, Button, ConfirmDialog, ErrorState, IconAlert, IconCheck, IconInfo, Select, TextArea } from '../../../ui/index.ts';
import {
  describeImageDisplay,
  formatDuration,
  issuesByField,
  issuesFor,
  optionsLostBySwitchingToTrueFalse,
  pointsLabel,
  QUESTION_TYPES,
  sameImageDisplay,
  switchType,
  type QuestionContent,
} from '../editorModel.ts';
import type { QuestionView } from '../syncEngine.ts';
import { ImageDisplayDialog } from './ImageDisplayDialog.tsx';
import { ImageField } from './ImageField.tsx';
import { OptionsEditor } from './OptionsEditor.tsx';
import type { PresencePerson } from './QuestionList.tsx';

export interface FocusRequest {
  questionId: string;
  field: string;
  /** Changes on every request so the same field can be focused twice. */
  nonce: number;
}

export interface QuestionEditorProps {
  quizId: string;
  view: QuestionView;
  index: number;
  total: number;
  onEdit: (id: string, update: (c: QuestionContent) => QuestionContent) => void;
  /** Ask the engine to save now (surfaces a pending conflict right away). */
  onSaveNow: (id: string) => void;
  onRetry: (id: string) => void;
  /** Show every field problem (after a failed publish). */
  revealIssues: boolean;
  focusRequest: FocusRequest | null;
  others: PresencePerson[];
  disabled?: boolean;
}

/** id of the element that a publish issue `field` should focus. */
export function fieldElementId(prefix: string, field: string): string {
  if (field === 'prompt') return `${prefix}-prompt`;
  if (field === 'durationSec') return `${prefix}-duration`;
  if (field === 'points') return `${prefix}-points`;
  if (field === 'type') return `${prefix}-type`;
  const m = /^options\.(\d+)/.exec(field);
  if (m) return `${prefix}-option-${m[1]}`;
  if (field === 'options') return `${prefix}-option-0`;
  return `${prefix}-prompt`;
}

/** Focus (and scroll to) the control for an issue field; falls back to the correct-answer marker, then the prompt. */
export function focusIssueField(prefix: string, field: string): boolean {
  const n = /^options\.(\d+)/.exec(field)?.[1] ?? '0';
  const target =
    document.getElementById(fieldElementId(prefix, field)) ??
    (field.startsWith('options') ? document.getElementById(`${prefix}-correct-${n}`) : null) ??
    document.getElementById(`${prefix}-prompt`);
  if (!target) return false;
  target.scrollIntoView({ block: 'center', behavior: 'smooth' });
  target.focus({ preventScroll: true });
  return true;
}

export function QuestionEditor({ quizId, view, index, total, onEdit, onSaveNow, onRetry, revealIssues, focusRequest, others, disabled }: QuestionEditorProps) {
  const { id, local } = view;
  const prefix = `q-${id}`;
  const edit = (update: (c: QuestionContent) => QuestionContent) => onEdit(id, update);
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
  const [pendingType, setPendingType] = useState<QuestionType | null>(null);
  const [adjusting, setAdjusting] = useState(false);
  const touch = (field: string) => setTouched((t) => (t.has(field) ? t : new Set(t).add(field)));
  const show = (field: string) => revealIssues || touched.has(field);

  const issues = useMemo(() => issuesFor(id, local), [id, local]);
  const byField = useMemo(() => issuesByField(issues), [issues]);
  const poll = local.type === 'poll';

  // Jump-to-field requests (publish issues dialog).
  useEffect(() => {
    if (!focusRequest || focusRequest.questionId !== id) return;
    // Wait a frame so a freshly selected question has rendered its fields.
    const raf = requestAnimationFrame(() => focusIssueField(prefix, focusRequest.field));
    return () => cancelAnimationFrame(raf);
  }, [focusRequest, id, prefix]);

  function requestType(type: QuestionType) {
    if (type === local.type) return;
    if (type === 'truefalse' && optionsLostBySwitchingToTrueFalse(local).length > 0) {
      setPendingType(type);
      return;
    }
    edit((c) => switchType(c, type));
  }

  const durationOptions = useMemo(() => {
    const presets: number[] = [...DURATION_PRESETS_SEC];
    if (!presets.includes(local.durationSec)) presets.push(local.durationSec);
    return presets.sort((a, b) => a - b).map((s) => ({ value: String(s), label: formatDuration(s) }));
  }, [local.durationSec]);

  const pointsOptions = useMemo(() => {
    const presets: number[] = [...POINTS_PRESETS];
    if (!presets.includes(local.points)) presets.push(local.points);
    return presets.sort((a, b) => a - b).map((p) => ({ value: String(p), label: pointsLabel(p) }));
  }, [local.points]);

  const lostOnSwitch = pendingType ? optionsLostBySwitchingToTrueFalse(local) : [];

  return (
    <section aria-labelledby={`${prefix}-heading`} className="flex flex-col gap-6">
      {/* Heading row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id={`${prefix}-heading`} className="text-2xl font-bold">
            Question {index + 1} <span className="font-semibold text-ink-subtle">of {total}</span>
          </h2>
          {view.updatedBy ? (
            <Badge tone="info" icon={<IconInfo size={14} />}>
              Updated by {view.updatedBy}
            </Badge>
          ) : null}
        </div>
        {others.length > 0 ? (
          <div className="flex items-center gap-2 text-sm text-ink-muted">
            <AvatarStack people={others} size="xs" label="Also on this question" />
            <span>{others.length === 1 ? `${others[0].name} is here too` : `${others.length} others here`}</span>
          </div>
        ) : null}
      </div>

      {view.remoteChangeBy && !view.conflict ? (
        <div role="status" className="flex flex-wrap items-center gap-3 rounded-control border border-warn/30 bg-warn-soft px-4 py-3 text-sm text-warn">
          <IconAlert size={18} className="shrink-0" />
          <p className="min-w-0 flex-1 font-medium">
            {view.remoteChangeBy.charAt(0).toUpperCase() + view.remoteChangeBy.slice(1)} changed this question while you were editing. You’ll choose
            which version to keep when it saves.
          </p>
          <Button size="sm" onClick={() => onSaveNow(id)}>
            Review now
          </Button>
        </div>
      ) : null}

      {view.error ? (
        <ErrorState variant="inline" title="This question isn’t saved" message={view.error} onRetry={() => onRetry(id)} retryLabel="Try saving again" />
      ) : null}

      {/* Publish checklist */}
      <div
        className={
          issues.length === 0
            ? 'flex items-center gap-2 rounded-control bg-good-soft px-4 py-3 text-sm font-semibold text-good'
            : 'flex flex-col gap-1.5 rounded-control border border-line bg-surface px-4 py-3 text-sm'
        }
      >
        {issues.length === 0 ? (
          <>
            <IconCheck size={18} />
            Ready to play
          </>
        ) : (
          <>
            <p className="font-semibold text-ink">Before you can publish</p>
            <ul className="flex flex-col gap-1 text-ink-muted">
              {issues.map((issue) => (
                <li key={`${issue.field}-${issue.message}`} className="flex items-start gap-2">
                  <IconAlert size={15} className="mt-0.5 shrink-0 text-warn" />
                  <button
                    type="button"
                    className="text-left underline decoration-line-strong underline-offset-2 hover:text-ink hover:decoration-ink"
                    onClick={() => focusIssueField(prefix, issue.field)}
                  >
                    {issue.message}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      {/* Settings row */}
      <div className="grid gap-4 sm:grid-cols-3">
        <Select
          id={`${prefix}-type`}
          label="Question type"
          value={local.type}
          disabled={disabled}
          hint={QUESTION_TYPE_HINTS[local.type]}
          options={QUESTION_TYPES.map((t) => ({ value: t, label: QUESTION_TYPE_LABELS[t] }))}
          onChange={(e) => requestType(e.target.value as QuestionType)}
        />
        <Select
          id={`${prefix}-duration`}
          label="Time limit"
          value={String(local.durationSec)}
          disabled={disabled}
          error={show('durationSec') ? byField.durationSec?.[0] : null}
          options={durationOptions}
          onChange={(e) => {
            const durationSec = Number(e.target.value);
            edit((c) => ({ ...c, durationSec }));
          }}
        />
        <Select
          id={`${prefix}-points`}
          label="Points"
          value={String(poll ? 0 : local.points)}
          disabled={disabled || poll}
          hint={poll ? 'Polls are never scored.' : 'Faster correct answers earn more, down to half.'}
          error={show('points') ? byField.points?.[0] : null}
          options={pointsOptions}
          onChange={(e) => {
            const points = Number(e.target.value);
            edit((c) => ({ ...c, points }));
          }}
        />
      </div>

      <TextArea
        id={`${prefix}-prompt`}
        label="Question"
        placeholder={local.type === 'truefalse' ? 'e.g. The Great Wall of China is visible from space.' : local.type === 'poll' ? 'e.g. Where should we go for the team lunch?' : 'e.g. Which planet has the most moons?'}
        rows={3}
        value={local.prompt}
        maxLength={LIMITS.prompt}
        showCount
        disabled={disabled}
        error={show('prompt') ? byField.prompt?.[0] : null}
        onBlur={() => touch('prompt')}
        onChange={(e) => {
          const prompt = e.target.value;
          edit((c) => ({ ...c, prompt }));
        }}
        textareaClassName="text-lg! font-semibold"
      />

      <ImageField
        quizId={quizId}
        label="Question image"
        altInputId={`${prefix}-image-alt`}
        imageKey={local.imageKey}
        imageAlt={local.imageAlt}
        disabled={disabled}
        // A new or removed picture starts from the original framing (settings made for the old one would crop it oddly).
        onImage={(key) => edit((c) => (key ? { ...c, imageKey: key, imageDisplay: null } : { ...c, imageKey: null, imageAlt: '', imageDisplay: null }))}
        onAlt={(alt) => edit((c) => ({ ...c, imageAlt: alt }))}
        onAdjust={() => setAdjusting(true)}
        adjustSummary={describeImageDisplay(local.imageDisplay)}
      />
      {adjusting && local.imageKey ? (
        <ImageDisplayDialog
          open
          onClose={() => setAdjusting(false)}
          questionId={id}
          content={local}
          index={index}
          total={total}
          onSave={(imageDisplay) => edit((c) => (sameImageDisplay(c.imageDisplay, imageDisplay) ? c : { ...c, imageDisplay }))}
        />
      ) : null}

      <OptionsEditor
        quizId={quizId}
        idPrefix={prefix}
        content={local}
        onEdit={edit}
        issues={byField}
        showIssues={revealIssues || touched.has('options')}
        onTouched={() => touch('options')}
        disabled={disabled}
      />

      <TextArea
        id={`${prefix}-explanation`}
        label="Explanation"
        optional
        hint="Shown on the big screen and on phones after the answer is revealed."
        placeholder="e.g. Saturn has 146 confirmed moons — more than any other planet."
        rows={2}
        value={local.explanation}
        maxLength={LIMITS.explanation}
        showCount
        disabled={disabled}
        onChange={(e) => {
          const explanation = e.target.value;
          edit((c) => ({ ...c, explanation }));
        }}
      />

      <ConfirmDialog
        open={pendingType !== null}
        title="Switch to True or false?"
        message={`True or false questions have exactly two fixed answers. ${
          lostOnSwitch.length === 1 ? '1 answer' : `${lostOnSwitch.length} answers`
        } will be removed or relabelled, along with answer images.`}
        confirmLabel="Switch type"
        onConfirm={() => {
          if (pendingType) edit((c) => switchType(c, pendingType));
        }}
        onClose={() => setPendingType(null)}
      />
    </section>
  );
}
