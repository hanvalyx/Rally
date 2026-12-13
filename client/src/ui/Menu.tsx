/**
 * Menu button (WAI-ARIA menu pattern): a trigger with aria-haspopup="menu" opening a
 * list of actions. ↑/↓/Home/End move, Enter/Space select, Esc or Tab closes, focus
 * returns to the trigger before the selected action runs (so dialogs opened from a
 * menu restore focus correctly).
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { cx } from './cx.ts';
import { buttonClasses, iconButtonClasses, type ButtonVariant } from './Button.tsx';
import { IconMore } from './icons.tsx';

export type MenuItem =
  | {
      /** Visible label. */
      label: string;
      /** Action to run. */
      onSelect?: () => void;
      /** Or navigate to a client route. */
      to?: string;
      /** Or follow a plain link (downloads). */
      href?: string;
      icon?: ReactNode;
      /** Destructive styling. */
      danger?: boolean;
      disabled?: boolean;
      /** Extra detail under the label. */
      description?: string;
    }
  | { separator: true };

export interface MenuProps {
  items: readonly MenuItem[];
  /** Accessible name for the trigger, e.g. "More actions for Team trivia". */
  label: string;
  /** Visible trigger content. Default: a "⋯" icon-only button. */
  trigger?: ReactNode;
  triggerVariant?: ButtonVariant;
  /** Which edge of the trigger the menu aligns to (default 'end'). */
  align?: 'start' | 'end';
  /** Optional non-interactive header (e.g. signed-in user's name and email). */
  header?: ReactNode;
  className?: string;
  triggerClassName?: string;
}

type ActionItem = Exclude<MenuItem, { separator: true }>;
const isAction = (i: MenuItem): i is ActionItem => !('separator' in i);

export function Menu({ items, label, trigger, triggerVariant = 'ghost', align = 'end', header, className, triggerClassName }: MenuProps) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLElement | null>>([]);
  const navigate = useNavigate();
  const focusOnOpen = useRef<'first' | 'last'>('first');

  const actionable = items.map((item, index) => ({ item, index })).filter((x) => isAction(x.item) && !x.item.disabled);

  useEffect(() => {
    if (!open) return;
    const idx = focusOnOpen.current === 'first' ? actionable[0]?.index : actionable[actionable.length - 1]?.index;
    if (idx !== undefined) itemRefs.current[idx]?.focus();
    function onPointerDown(e: PointerEvent) {
      const target = e.target as Node;
      if (!menuRef.current?.contains(target) && !triggerRef.current?.contains(target)) setOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function close(returnFocus = true) {
    setOpen(false);
    if (returnFocus) triggerRef.current?.focus();
  }

  function run(item: ActionItem) {
    close(true);
    if (item.to) navigate(item.to);
    else if (item.href) window.location.assign(item.href);
    item.onSelect?.();
  }

  function onTriggerKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      focusOnOpen.current = e.key === 'ArrowDown' ? 'first' : 'last';
      setOpen(true);
    }
  }

  function onMenuKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const current = itemRefs.current.findIndex((el) => el === document.activeElement);
    const pos = actionable.findIndex((x) => x.index === current);
    const focusAt = (p: number) => itemRefs.current[actionable[(p + actionable.length) % actionable.length].index]?.focus();
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        focusAt(pos + 1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        focusAt(pos - 1);
        break;
      case 'Home':
        e.preventDefault();
        focusAt(0);
        break;
      case 'End':
        e.preventDefault();
        focusAt(actionable.length - 1);
        break;
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        close(true);
        break;
      case 'Tab':
        close(false);
        break;
    }
  }

  return (
    <div className={cx('relative inline-flex', className)}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={trigger ? undefined : label}
        title={trigger ? undefined : label}
        onClick={() => {
          focusOnOpen.current = 'first';
          setOpen((o) => !o);
        }}
        onKeyDown={onTriggerKeyDown}
        className={
          trigger
            ? buttonClasses({ variant: triggerVariant, className: triggerClassName })
            : iconButtonClasses({ variant: triggerVariant, className: triggerClassName })
        }
      >
        {trigger ?? <IconMore />}
        {trigger ? <span className="sr-only">{label}</span> : null}
      </button>
      {open ? (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKeyDown}
          className={cx(
            'on-light absolute top-full z-40 mt-2 min-w-56 overflow-hidden rounded-2xl border border-line bg-surface py-1.5 text-ink shadow-pop',
            'motion-safe:animate-fade-in',
            align === 'end' ? 'right-0' : 'left-0',
          )}
        >
          {header ? <div className="border-b border-line px-4 pb-3 pt-2">{header}</div> : null}
          {items.map((item, index) => {
            if (!isAction(item)) return <div key={`sep-${index}`} role="separator" className="my-1.5 border-t border-line" />;
            return (
              <button
                key={`${item.label}-${index}`}
                ref={(el) => {
                  itemRefs.current[index] = el;
                }}
                type="button"
                role="menuitem"
                tabIndex={-1}
                disabled={item.disabled}
                onClick={() => run(item)}
                className={cx(
                  'flex min-h-12 w-full items-center gap-3 px-4 py-2 text-left text-[0.9375rem] font-medium',
                  'focus-visible:bg-cobalt-soft focus-visible:-outline-offset-[3px] hover:bg-paper disabled:cursor-not-allowed disabled:opacity-50',
                  item.danger ? 'text-bad focus-visible:bg-bad-soft' : 'text-ink',
                )}
              >
                {item.icon ? <span className={cx('inline-flex shrink-0', item.danger ? 'text-bad' : 'text-ink-muted')}>{item.icon}</span> : null}
                <span className="flex min-w-0 flex-col">
                  <span>{item.label}</span>
                  {item.description ? <span className="text-sm font-normal text-ink-muted">{item.description}</span> : null}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
