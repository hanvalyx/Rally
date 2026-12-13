/**
 * Form controls: TextField, TextArea, Select, Checkbox, Switch.
 * Every control has a real <label>, hint/error wired through aria-describedby,
 * aria-invalid on error, and ≥48px height. They adapt automatically inside `.stage`.
 */
import { useId, useState, type ChangeEvent, type InputHTMLAttributes, type ReactNode, type Ref, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { cx } from './cx.ts';
import { IconCheck, IconChevronDown, IconAlert } from './icons.tsx';

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

const LABEL = 'block text-sm font-semibold text-ink stage:text-stage-50';
const HINT = 'text-sm text-ink-muted stage:text-stage-200';
const ERROR = 'flex items-start gap-1.5 text-sm font-medium text-bad stage:text-bad-bright';

const CONTROL =
  'w-full rounded-control border-2 border-line-strong bg-surface text-ink placeholder:text-ink-subtle ' +
  'transition-colors hover:border-stage-400 focus:border-ink focus-visible:outline-offset-1 ' +
  'disabled:cursor-not-allowed disabled:bg-paper disabled:text-ink-subtle ' +
  'aria-invalid:border-bad aria-invalid:hover:border-bad ' +
  'stage:border-stage-500 stage:bg-stage-800 stage:text-white stage:placeholder:text-stage-300 stage:hover:border-stage-300 stage:focus:border-flare ' +
  'stage:aria-invalid:border-bad-bright';

export interface FieldMetaProps {
  /** Visible label (required for accessibility; use hideLabel to make it screen-reader only). */
  label: ReactNode;
  /** Helper text under the control. */
  hint?: ReactNode;
  /** Error message; sets aria-invalid and replaces nothing (hint stays). */
  error?: string | null;
  /** Visually hide the label (still read by screen readers). */
  hideLabel?: boolean;
  /** Shows "Optional" next to the label. */
  optional?: boolean;
  /** Show a "12 / 120" character counter (needs maxLength). */
  showCount?: boolean;
  /** Wrapper class (layout/margins). */
  className?: string;
}

interface FieldShellProps extends FieldMetaProps {
  id: string;
  hintId: string;
  errorId: string;
  countId: string;
  count?: { length: number; max: number } | null;
  children: ReactNode;
}

function FieldShell({ id, label, hint, error, hideLabel, optional, className, hintId, errorId, countId, count, children }: FieldShellProps) {
  return (
    <div className={cx('flex flex-col gap-1.5', className)}>
      <div className={cx('flex items-baseline justify-between gap-3', hideLabel && 'sr-only')}>
        <label htmlFor={id} className={LABEL}>
          {label}
          {optional ? <span className="ml-1.5 font-normal text-ink-subtle stage:text-stage-300">Optional</span> : null}
        </label>
      </div>
      {children}
      {(hint || error || count) && (
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            {error ? (
              <p id={errorId} className={ERROR}>
                <IconAlert size={16} className="mt-0.5 shrink-0" />
                <span>{error}</span>
              </p>
            ) : null}
            {hint ? (
              <p id={hintId} className={HINT}>
                {hint}
              </p>
            ) : null}
          </div>
          {count ? (
            <p
              id={countId}
              className={cx(
                'shrink-0 text-xs tabular-nums',
                count.length > count.max ? 'font-semibold text-bad stage:text-bad-bright' : count.max - count.length <= 10 ? 'font-semibold text-warn stage:text-flare' : 'text-ink-subtle stage:text-stage-300',
              )}
            >
              <span aria-hidden="true">
                {count.length} / {count.max}
              </span>
              <span className="sr-only">
                {count.length} of {count.max} characters used
              </span>
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

/** Join the ids that are present (values are `cond && id` expressions). */
function describedBy(ids: unknown[], extra?: string): string | undefined {
  const all = [...ids, extra].filter((v): v is string => typeof v === 'string' && v.length > 0).join(' ');
  return all || undefined;
}

function useCharCount(value: unknown, defaultValue: unknown) {
  const controlled = value !== undefined;
  const [uncontrolledLen, setLen] = useState(() => String(defaultValue ?? '').length);
  const length = controlled ? String(value ?? '').length : uncontrolledLen;
  return { length, track: (e: { target: { value: string } }) => !controlled && setLen(e.target.value.length) };
}

// ---------------------------------------------------------------------------
// TextField
// ---------------------------------------------------------------------------

export interface TextFieldProps extends FieldMetaProps, Omit<InputHTMLAttributes<HTMLInputElement>, 'className' | 'size'> {
  /** 'md' = 48px, 'lg' = 56px with larger text (good for nickname/PIN entry). */
  size?: 'md' | 'lg';
  /** Element shown inside the field on the left (decorative icon). */
  leading?: ReactNode;
  /** Element shown inside the field on the right (e.g. a show-password IconButton). */
  trailing?: ReactNode;
  inputClassName?: string;
  ref?: Ref<HTMLInputElement>;
}

export function TextField({
  label, hint, error, hideLabel, optional, showCount, className, size = 'md', leading, trailing, inputClassName,
  id: idProp, maxLength, value, defaultValue, onChange, ref, 'aria-describedby': ariaDescribedBy, ...rest
}: TextFieldProps) {
  const autoId = useId();
  const id = idProp ?? `f${autoId}`;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const countId = `${id}-count`;
  const { length, track } = useCharCount(value, defaultValue);
  const count = showCount && maxLength ? { length, max: maxLength } : null;

  return (
    <FieldShell
      id={id} label={label} hint={hint} error={error} hideLabel={hideLabel} optional={optional}
      className={className} hintId={hintId} errorId={errorId} countId={countId} count={count}
    >
      <div className="relative flex items-center">
        {leading ? (
          <span className="pointer-events-none absolute left-3.5 inline-flex text-ink-subtle stage:text-stage-300">{leading}</span>
        ) : null}
        <input
          ref={ref}
          id={id}
          value={value}
          defaultValue={defaultValue}
          maxLength={maxLength}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy([error && errorId, hint && hintId, count && countId], ariaDescribedBy)}
          onChange={(e: ChangeEvent<HTMLInputElement>) => {
            track(e);
            onChange?.(e);
          }}
          className={cx(
            CONTROL,
            size === 'lg' ? 'h-14 px-4 text-lg' : 'h-12 px-3.5 text-[0.9375rem]',
            leading ? 'pl-11' : null,
            trailing ? 'pr-14' : null,
            inputClassName,
          )}
          {...rest}
        />
        {trailing ? <span className="absolute right-1 inline-flex">{trailing}</span> : null}
      </div>
    </FieldShell>
  );
}

// ---------------------------------------------------------------------------
// TextArea
// ---------------------------------------------------------------------------

export interface TextAreaProps extends FieldMetaProps, Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'className'> {
  textareaClassName?: string;
  ref?: Ref<HTMLTextAreaElement>;
}

export function TextArea({
  label, hint, error, hideLabel, optional, showCount, className, textareaClassName,
  id: idProp, maxLength, value, defaultValue, onChange, rows = 3, ref, 'aria-describedby': ariaDescribedBy, ...rest
}: TextAreaProps) {
  const autoId = useId();
  const id = idProp ?? `f${autoId}`;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const countId = `${id}-count`;
  const { length, track } = useCharCount(value, defaultValue);
  const count = showCount && maxLength ? { length, max: maxLength } : null;

  return (
    <FieldShell
      id={id} label={label} hint={hint} error={error} hideLabel={hideLabel} optional={optional}
      className={className} hintId={hintId} errorId={errorId} countId={countId} count={count}
    >
      <textarea
        ref={ref}
        id={id}
        rows={rows}
        value={value}
        defaultValue={defaultValue}
        maxLength={maxLength}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy([error && errorId, hint && hintId, count && countId], ariaDescribedBy)}
        onChange={(e) => {
          track(e);
          onChange?.(e);
        }}
        className={cx(CONTROL, 'min-h-12 resize-y px-3.5 py-3 text-[0.9375rem] leading-relaxed', textareaClassName)}
        {...rest}
      />
    </FieldShell>
  );
}

// ---------------------------------------------------------------------------
// Select
// ---------------------------------------------------------------------------

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps extends Omit<FieldMetaProps, 'showCount'>, Omit<SelectHTMLAttributes<HTMLSelectElement>, 'className'> {
  /** Options; alternatively pass <option> children. */
  options?: readonly SelectOption[];
  selectClassName?: string;
  ref?: Ref<HTMLSelectElement>;
}

export function Select({
  label, hint, error, hideLabel, optional, className, selectClassName, options, children,
  id: idProp, ref, 'aria-describedby': ariaDescribedBy, ...rest
}: SelectProps) {
  const autoId = useId();
  const id = idProp ?? `f${autoId}`;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  return (
    <FieldShell
      id={id} label={label} hint={hint} error={error} hideLabel={hideLabel} optional={optional}
      className={className} hintId={hintId} errorId={errorId} countId={`${id}-count`}
    >
      <div className="relative">
        <select
          ref={ref}
          id={id}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy([error && errorId, hint && hintId], ariaDescribedBy)}
          className={cx(CONTROL, 'h-12 appearance-none pl-3.5 pr-11 text-[0.9375rem]', selectClassName)}
          {...rest}
        >
          {options
            ? options.map((o) => (
                <option key={o.value} value={o.value} disabled={o.disabled}>
                  {o.label}
                </option>
              ))
            : children}
        </select>
        <IconChevronDown size={18} className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-ink-muted stage:text-stage-200" />
      </div>
    </FieldShell>
  );
}

// ---------------------------------------------------------------------------
// Checkbox
// ---------------------------------------------------------------------------

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'className' | 'size'> {
  label: ReactNode;
  description?: ReactNode;
  error?: string | null;
  className?: string;
  ref?: Ref<HTMLInputElement>;
}

export function Checkbox({ label, description, error, className, id: idProp, ref, disabled, ...rest }: CheckboxProps) {
  const autoId = useId();
  const id = idProp ?? `c${autoId}`;
  const descId = `${id}-desc`;
  const errorId = `${id}-error`;
  return (
    <div className={cx('flex flex-col gap-1', className)}>
      <label
        htmlFor={id}
        className={cx('group flex min-h-12 items-start gap-3 py-2.5', disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer')}
      >
        <span className="relative mt-px inline-flex h-6 w-6 shrink-0">
          <input
            ref={ref}
            id={id}
            type="checkbox"
            disabled={disabled}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy([description && descId, error && errorId])}
            className={cx(
              'peer h-6 w-6 appearance-none rounded-md border-2 border-line-strong bg-surface transition-colors',
              'checked:border-ink checked:bg-ink group-hover:border-stage-400 checked:group-hover:border-ink',
              'stage:border-stage-300 stage:bg-stage-800 stage:checked:border-flare stage:checked:bg-flare',
              'aria-invalid:border-bad',
            )}
            {...rest}
          />
          <IconCheck
            size={16}
            strokeWidth={3}
            className="pointer-events-none absolute left-1 top-1 text-white opacity-0 peer-checked:opacity-100 stage:text-ink"
          />
        </span>
        <span className="flex flex-col gap-0.5">
          <span className="text-[0.9375rem] font-medium text-ink stage:text-white">{label}</span>
          {description ? (
            <span id={descId} className="text-sm text-ink-muted stage:text-stage-200">
              {description}
            </span>
          ) : null}
        </span>
      </label>
      {error ? (
        <p id={errorId} className={ERROR}>
          <IconAlert size={16} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </p>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Switch
// ---------------------------------------------------------------------------

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Visible label. */
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  /** Put the label before (default) or after the track. */
  labelPosition?: 'start' | 'end';
  className?: string;
  id?: string;
}

/** role="switch" toggle for immediate on/off settings (e.g. "Lock joining"). */
export function Switch({ checked, onChange, label, description, disabled, labelPosition = 'start', className, id: idProp }: SwitchProps) {
  const autoId = useId();
  const id = idProp ?? `s${autoId}`;
  const labelId = `${id}-label`;
  const descId = `${id}-desc`;
  const text = (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span id={labelId} className="text-[0.9375rem] font-medium text-ink stage:text-white">
        {label}
      </span>
      {description ? (
        <span id={descId} className="text-sm text-ink-muted stage:text-stage-200">
          {description}
        </span>
      ) : null}
    </span>
  );
  return (
    <div className={cx('flex min-h-12 items-center gap-4', labelPosition === 'start' && 'justify-between', className)}>
      {labelPosition === 'start' && text}
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        aria-describedby={description ? descId : undefined}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx(
          "relative inline-flex h-8 w-14 shrink-0 items-center rounded-full border-2 transition-colors before:absolute before:-inset-2 before:content-['']",
          'disabled:cursor-not-allowed disabled:opacity-55',
          checked
            ? 'border-ink bg-ink stage:border-flare stage:bg-flare'
            : 'border-line-strong bg-paper stage:border-stage-400 stage:bg-stage-800',
        )}
      >
        <span
          aria-hidden="true"
          className={cx(
            'inline-flex h-6 w-6 items-center justify-center rounded-full shadow-sm transition-transform duration-150',
            checked ? 'translate-x-[1.625rem] bg-flare text-ink stage:bg-ink stage:text-flare' : 'translate-x-0.5 bg-white text-transparent stage:bg-stage-300',
          )}
        >
          <IconCheck size={14} strokeWidth={3} />
        </span>
      </button>
      {labelPosition === 'end' && text}
    </div>
  );
}
