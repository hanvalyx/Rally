/**
 * Read-only value + copy button with visible and announced feedback.
 * Works on insecure origins too (LAN http during events), where navigator.clipboard
 * is unavailable: it falls back to execCommand('copy'), then to "press Ctrl+C".
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { cx } from './cx.ts';
import { buttonClasses } from './Button.tsx';
import { IconCheck, IconCopy } from './icons.tsx';

export interface CopyFieldProps {
  label: ReactNode;
  value: string;
  hint?: ReactNode;
  hideLabel?: boolean;
  /** Button text (default "Copy"). Use something specific like "Copy link". */
  copyLabel?: string;
  /** Feedback text after a successful copy (default "Copied"). */
  copiedLabel?: string;
  onCopied?: () => void;
  /** Use a monospace-free tabular style for codes (e.g. PINs). */
  emphasis?: boolean;
  className?: string;
}

export async function copyText(text: string, fallbackInput?: HTMLInputElement | null): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to legacy path
  }
  try {
    const el = fallbackInput ?? Object.assign(document.createElement('textarea'), { value: text });
    if (!fallbackInput) {
      el.setAttribute('readonly', '');
      el.style.position = 'fixed';
      el.style.opacity = '0';
      document.body.appendChild(el);
    }
    el.select();
    const ok = document.execCommand('copy');
    if (!fallbackInput) el.remove();
    return ok;
  } catch {
    return false;
  }
}

export function CopyField({
  label,
  value,
  hint,
  hideLabel,
  copyLabel = 'Copy',
  copiedLabel = 'Copied',
  onCopied,
  emphasis,
  className,
}: CopyFieldProps) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');

  useEffect(() => {
    if (status === 'idle') return;
    const t = window.setTimeout(() => setStatus('idle'), 2200);
    return () => window.clearTimeout(t);
  }, [status]);

  async function handleCopy() {
    const ok = await copyText(value, inputRef.current);
    if (ok) {
      setStatus('copied');
      onCopied?.();
    } else {
      inputRef.current?.focus();
      inputRef.current?.select();
      setStatus('failed');
    }
  }

  return (
    <div className={cx('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className={cx('text-sm font-semibold text-ink stage:text-stage-50', hideLabel && 'sr-only')}>
        {label}
      </label>
      <div className="flex gap-2">
        <input
          ref={inputRef}
          id={id}
          readOnly
          value={value}
          onFocus={(e) => e.currentTarget.select()}
          aria-describedby={hint ? `${id}-hint` : undefined}
          className={cx(
            'h-12 min-w-0 flex-1 rounded-control border-2 border-line bg-paper px-3.5 text-ink focus:border-ink',
            'stage:border-stage-500 stage:bg-stage-800 stage:text-white',
            emphasis ? 'scoreboard text-xl tracking-wide' : 'text-[0.9375rem]',
          )}
        />
        <button type="button" onClick={handleCopy} className={buttonClasses({ variant: 'secondary', className: 'min-w-[7.5rem]' })}>
          {status === 'copied' ? <IconCheck size={18} strokeWidth={2.5} /> : <IconCopy size={18} />}
          <span>{status === 'copied' ? copiedLabel : copyLabel}</span>
        </button>
      </div>
      <p aria-live="polite" className="sr-only">
        {status === 'copied' ? copiedLabel : status === 'failed' ? 'Copy failed. The text is selected; press Control C to copy.' : ''}
      </p>
      {status === 'failed' ? (
        <p className="text-sm font-medium text-warn stage:text-flare">Couldn't copy automatically. The text is selected — press Ctrl+C (or ⌘C).</p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-sm text-ink-muted stage:text-stage-200">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
