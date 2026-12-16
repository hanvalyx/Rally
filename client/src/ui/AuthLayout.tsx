/**
 * AuthLayout — sign-in / register / invite screens. A stage panel carrying the brand
 * (shapes A–F) beside a quiet light form column. On small screens only the form shows.
 * A small theme switcher sits at the bottom of the form column.
 * Christmas theme: a thin holly ribbon across the top.
 */
import type { ReactNode } from 'react';
import { OPTION_STYLES } from '../game-ui/options.ts';
import { ThemeSwitcher, useTheme } from '../lib/theme.tsx';
import { Logo } from './Logo.tsx';

export interface AuthLayoutProps {
  /** Page heading (h1). */
  title: ReactNode;
  /** One line under the heading. */
  description?: ReactNode;
  children: ReactNode;
  /** Content under the form card (e.g. "New here? Create an account"). */
  footer?: ReactNode;
}

export function AuthLayout({ title, description, children, footer }: AuthLayoutProps) {
  const { theme } = useTheme();
  return (
    <div className="relative grid min-h-dvh bg-paper lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <aside className="stage stage-bg relative hidden flex-col justify-between overflow-hidden p-10 lg:flex xl:p-14">
        <Logo to="/" size="lg" />
        <div className="flex max-w-md flex-col gap-8">
          <p className="type-display font-extrabold text-[2.75rem] leading-[1.05] text-white xl:text-[3.25rem]">
            Write a quiz with your team. Run it live on any screen.
          </p>
          <ul aria-hidden="true" className="grid max-w-sm grid-cols-3 gap-3">
            {OPTION_STYLES.map((s) => (
              <li key={s.letter} className={`flex h-20 items-center justify-center gap-2 rounded-tile shadow-tile ${s.tile}`}>
                <s.Icon size={30} />
                <span className="scoreboard text-2xl leading-none">{s.letter}</span>
              </li>
            ))}
          </ul>
        </div>
        <p className="text-sm text-stage-300">Players join from their phones with a PIN. No account needed to play.</p>
      </aside>
      <main id="main" className="on-light flex flex-col items-center justify-center px-4 py-10 sm:px-8">
        <div className="mb-8 lg:hidden">
          <Logo to="/" size="md" />
        </div>
        <div className="w-full max-w-[26rem]">
          <h1 className="text-[2rem] font-bold leading-tight sm:text-[2.25rem]">{title}</h1>
          {description ? <p className="mt-2 text-base text-ink-muted">{description}</p> : null}
          <div className="mt-8">{children}</div>
          {footer ? <div className="mt-8 text-[0.9375rem] text-ink-muted">{footer}</div> : null}
          <div className="mt-10 flex items-center gap-3">
            <span aria-hidden="true" className="text-sm font-semibold text-ink-muted">
              Theme
            </span>
            <ThemeSwitcher tone="light" />
          </div>
        </div>
      </main>
      {theme === 'christmas' ? (
        /* Festive accent: a thin red/white/green ribbon across the top (out of flow; no layout, no clicks). */
        <div aria-hidden="true" className="holly-stripe pointer-events-none absolute inset-x-0 top-0 z-10 h-1.5" />
      ) : null}
    </div>
  );
}
