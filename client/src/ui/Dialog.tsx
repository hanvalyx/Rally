/**
 * Accessible modal dialog + ConfirmDialog.
 *  - Rendered in a portal on <body>; the app root is made `inert` while any dialog is open.
 *  - Focus moves into the dialog (initialFocusRef, else first focusable), Tab is trapped,
 *    Esc closes (unless dismissible=false), focus returns to the opener on close. If the
 *    opener is gone (e.g. "Remove player" removed its row), focus goes to the dialog still
 *    open underneath, else `returnFocusRef`, else <main id="main"> — never lost on <body>.
 *  - role="dialog" (or "alertdialog"), aria-modal, labelled by the title, described by `description`.
 *  - Always light-surfaced (`on-light`), even when opened from a stage screen.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { cx } from './cx.ts';
import { Button } from './Button.tsx';
import { IconButton } from './Button.tsx';
import { IconX, IconAlert } from './icons.tsx';
import { errorMessage } from '../lib/api.ts';

const FOCUSABLE =
  'a[href], area[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), ' +
  'textarea:not([disabled]), iframe, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.hasAttribute('inert') && el.getAttribute('aria-hidden') !== 'true' && el.getClientRects().length > 0,
  );
}

// Reference-counted inert/scroll lock so stacked dialogs behave.
let openCount = 0;
let savedOverflow = '';
let lastClosedAt = 0;
/** Panels of the dialogs currently open, oldest first (for focus return when stacked). */
const openPanels: HTMLElement[] = [];
function lockBackground() {
  openCount += 1;
  if (openCount === 1) {
    document.getElementById('root')?.setAttribute('inert', '');
    savedOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
}
function unlockBackground() {
  openCount = Math.max(0, openCount - 1);
  if (openCount === 0) {
    document.getElementById('root')?.removeAttribute('inert');
    document.body.style.overflow = savedOverflow;
    lastClosedAt = Date.now();
  }
}

/** ms since the last dialog closed (Infinity if none has). Lets global shortcuts ignore a stray key. */
export function msSinceDialogClosed(): number {
  return lastClosedAt === 0 ? Infinity : Date.now() - lastClosedAt;
}

function canFocus(el: HTMLElement | null | undefined): el is HTMLElement {
  return !!el && el.isConnected && !el.closest('[inert]');
}

/** Where focus goes when a dialog closes: the opener, else a sensible fallback (never <body>). */
function restoreFocus(opener: HTMLElement | null, fallback: HTMLElement | null | undefined): void {
  if (canFocus(opener) && opener !== document.body) {
    opener.focus();
    return;
  }
  const target = openPanels[openPanels.length - 1] ?? (canFocus(fallback) ? fallback : null) ?? document.getElementById('main');
  target?.focus({ preventScroll: true });
}

export interface DialogProps {
  open: boolean;
  /** Called on Esc, backdrop click, or the close button (when dismissible). */
  onClose: () => void;
  /** Visible heading; labels the dialog. */
  title: ReactNode;
  /** Optional supporting text; describes the dialog. */
  description?: ReactNode;
  children?: ReactNode;
  /** Action row, right-aligned (put the primary action last). */
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg';
  /** Element to focus when opened (default: first focusable in the body, else the panel). */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Focus target on close when the opener no longer exists (default: <main id="main">). */
  returnFocusRef?: RefObject<HTMLElement | null>;
  /** false = blocking: no Esc, no backdrop close, no close button. */
  dismissible?: boolean;
  /** Use 'alertdialog' for confirmations and blocking notices. */
  role?: 'dialog' | 'alertdialog';
  hideCloseButton?: boolean;
  className?: string;
}

const SIZES = { sm: 'max-w-md', md: 'max-w-lg', lg: 'max-w-2xl' } as const;

export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = 'md',
  initialFocusRef,
  returnFocusRef,
  dismissible = true,
  role = 'dialog',
  hideCloseButton,
  className,
}: DialogProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const returnFocusRefRef = useRef(returnFocusRef);
  returnFocusRefRef.current = returnFocusRef;

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const ownPanel = panelRef.current;
    if (ownPanel) openPanels.push(ownPanel);
    lockBackground();
    // Focus after paint so the portal content exists.
    const raf = requestAnimationFrame(() => {
      const panel = panelRef.current;
      if (!panel) return;
      const target = initialFocusRef?.current ?? focusables(panel.querySelector('[data-dialog-body]') ?? panel)[0] ?? focusables(panel)[0] ?? panel;
      target.focus();
    });
    return () => {
      cancelAnimationFrame(raf);
      if (ownPanel) {
        const i = openPanels.lastIndexOf(ownPanel);
        if (i >= 0) openPanels.splice(i, 1);
      }
      unlockBackground();
      restoreFocus(opener, returnFocusRefRef.current?.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open || typeof document === 'undefined') return null;

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (dismissible) onCloseRef.current();
      return;
    }
    if (e.key !== 'Tab' || !panelRef.current) return;
    e.stopPropagation();
    const items = focusables(panelRef.current);
    if (items.length === 0) {
      e.preventDefault();
      panelRef.current.focus();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === panelRef.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  }

  return createPortal(
    <div
      className="on-light fixed inset-0 z-50 flex items-end justify-center overflow-y-auto bg-stage-950/60 p-3 backdrop-blur-[2px] motion-safe:animate-fade-in sm:items-center sm:p-6"
      onMouseDown={(e) => {
        if (dismissible && e.target === e.currentTarget) onCloseRef.current();
      }}
    >
      <div
        ref={panelRef}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className={cx(
          'relative flex max-h-[calc(100dvh-1.5rem)] w-full flex-col rounded-sheet bg-surface text-ink shadow-pop outline-none',
          'motion-safe:animate-slide-up',
          SIZES[size],
          className,
        )}
      >
        <div className="flex items-start gap-4 px-6 pb-2 pt-6">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <h2 id={titleId} className="text-[1.375rem] font-bold leading-tight">
              {title}
            </h2>
            {description ? (
              <p id={descId} className="text-[0.9375rem] text-ink-muted">
                {description}
              </p>
            ) : null}
          </div>
          {dismissible && !hideCloseButton ? (
            <IconButton label="Close dialog" icon={<IconX />} size="sm" onClick={() => onCloseRef.current()} className="-mr-2 -mt-1" />
          ) : null}
        </div>
        {children ? (
          <div data-dialog-body className="min-h-0 flex-1 overflow-y-auto px-6 py-3">
            {children}
          </div>
        ) : null}
        {footer ? (
          <div className="flex flex-col-reverse gap-3 px-6 pb-6 pt-4 sm:flex-row sm:justify-end">{footer}</div>
        ) : (
          <div className="pb-4" />
        )}
      </div>
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------------------
// ConfirmDialog
// ---------------------------------------------------------------------------

export interface ConfirmDialogProps {
  open: boolean;
  title: ReactNode;
  /** Explain the consequence in plain words. */
  message?: ReactNode;
  children?: ReactNode;
  /** Name the action, e.g. "Delete quiz". */
  confirmLabel?: string;
  cancelLabel?: string;
  /** 'danger' for destructive actions (red confirm button; Cancel gets initial focus). */
  tone?: 'danger' | 'primary';
  /**
   * Runs on confirm. May return a promise: the button shows a spinner, errors are shown
   * inside the dialog, and onClose is called automatically once it resolves.
   */
  onConfirm: () => void | Promise<void>;
  /** Called on cancel / Esc, and after a successful confirm. */
  onClose: () => void;
  /** Focus target on close if confirming removed the opener (see Dialog). */
  returnFocusRef?: RefObject<HTMLElement | null>;
}

export function ConfirmDialog({
  open,
  title,
  message,
  children,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'primary',
  onConfirm,
  onClose,
  returnFocusRef,
}: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) {
      setError(null);
      setBusy(false);
    }
  }, [open]);

  async function handleConfirm() {
    setError(null);
    setBusy(true);
    try {
      await onConfirm();
      setBusy(false);
      onClose();
    } catch (err) {
      setBusy(false);
      setError(errorMessage(err));
    }
  }

  return (
    <Dialog
      open={open}
      onClose={() => !busy && onClose()}
      title={title}
      description={message}
      size="sm"
      role="alertdialog"
      dismissible={!busy}
      hideCloseButton
      initialFocusRef={tone === 'danger' ? cancelRef : confirmRef}
      returnFocusRef={returnFocusRef}
      footer={
        <>
          <Button ref={cancelRef} variant="ghost" onClick={onClose} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button ref={confirmRef} variant={tone === 'danger' ? 'danger' : 'primary'} onClick={handleConfirm} loading={busy}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children || error ? (
        <>
          {children}
          {error ? (
            <p role="alert" className="mt-2 flex items-start gap-2 rounded-control bg-bad-soft p-3 text-sm font-medium text-bad">
              <IconAlert size={18} className="mt-px shrink-0" />
              <span>{error}</span>
            </p>
          ) : null}
        </>
      ) : null}
    </Dialog>
  );
}
