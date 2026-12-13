/**
 * Accessible tabs (WAI-ARIA tabs pattern, automatic activation).
 * ←/→ move between tabs, Home/End jump; only the active tab is in the tab order.
 */
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { cx } from './cx.ts';

export interface TabItem {
  id: string;
  label: ReactNode;
  content: ReactNode;
  disabled?: boolean;
  /** Small trailing element, e.g. a count badge. */
  badge?: ReactNode;
}

export interface TabsProps {
  items: readonly TabItem[];
  /** Accessible name for the tab list, e.g. "Preview mode". */
  label: string;
  /** Controlled active tab id. */
  value?: string;
  /** Initial tab when uncontrolled (default: first enabled). */
  defaultValue?: string;
  onChange?: (id: string) => void;
  /** 'pill' (default) segmented control; 'underline' for page-level sections. */
  variant?: 'pill' | 'underline';
  /** Keep inactive panels mounted (hidden) to preserve their state. */
  keepMounted?: boolean;
  className?: string;
  panelClassName?: string;
}

export function Tabs({
  items,
  label,
  value,
  defaultValue,
  onChange,
  variant = 'pill',
  keepMounted,
  className,
  panelClassName,
}: TabsProps) {
  const baseId = useId();
  const firstEnabled = items.find((i) => !i.disabled)?.id ?? items[0]?.id;
  const [internal, setInternal] = useState(defaultValue ?? firstEnabled);
  const active = value ?? internal;
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});

  function select(id: string) {
    if (value === undefined) setInternal(id);
    onChange?.(id);
  }

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    const enabled = items.filter((i) => !i.disabled);
    const idx = enabled.findIndex((i) => i.id === active);
    let next: TabItem | undefined;
    if (e.key === 'ArrowRight') next = enabled[(idx + 1) % enabled.length];
    else if (e.key === 'ArrowLeft') next = enabled[(idx - 1 + enabled.length) % enabled.length];
    else if (e.key === 'Home') next = enabled[0];
    else if (e.key === 'End') next = enabled[enabled.length - 1];
    if (!next) return;
    e.preventDefault();
    select(next.id);
    refs.current[next.id]?.focus();
  }

  const tabId = (id: string) => `${baseId}-tab-${id}`;
  const panelId = (id: string) => `${baseId}-panel-${id}`;

  return (
    <div className={className}>
      <div
        role="tablist"
        aria-label={label}
        className={cx(
          variant === 'pill'
            ? 'inline-flex flex-wrap gap-1 rounded-2xl bg-stage-100 p-1 stage:bg-white/10'
            : 'flex flex-wrap gap-2 border-b-2 border-line stage:border-white/15',
        )}
      >
        {items.map((item) => {
          const selected = item.id === active;
          return (
            <button
              key={item.id}
              ref={(el) => {
                refs.current[item.id] = el;
              }}
              id={tabId(item.id)}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={panelId(item.id)}
              tabIndex={selected ? 0 : -1}
              disabled={item.disabled}
              onClick={() => select(item.id)}
              onKeyDown={onKeyDown}
              className={cx(
                'inline-flex min-h-12 items-center gap-2 px-4 text-[0.9375rem] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                variant === 'pill'
                  ? selected
                    ? 'rounded-xl bg-surface text-ink shadow-[0_1px_0_0_var(--color-line-strong)] stage:bg-flare stage:text-ink'
                    : 'rounded-xl text-ink-muted hover:text-ink stage:text-stage-200 stage:hover:text-white'
                  : selected
                    ? '-mb-0.5 border-b-[3px] border-ink text-ink stage:border-flare stage:text-white'
                    : '-mb-0.5 border-b-[3px] border-transparent text-ink-muted hover:text-ink stage:text-stage-200 stage:hover:text-white',
              )}
            >
              {item.label}
              {item.badge}
            </button>
          );
        })}
      </div>
      {items.map((item) => {
        const selected = item.id === active;
        if (!selected && !keepMounted) return null;
        return (
          <div
            key={item.id}
            id={panelId(item.id)}
            role="tabpanel"
            aria-labelledby={tabId(item.id)}
            hidden={!selected}
            tabIndex={0}
            className={cx('mt-5 rounded-lg', panelClassName)}
          >
            {item.content}
          </div>
        );
      })}
    </div>
  );
}
