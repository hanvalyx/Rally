/**
 * AppShell — chrome for signed-in authoring pages (dashboard, editor, share, preview, results).
 * Skip link → sticky top bar (logo, primary nav, optional header slot, theme switcher, user menu)
 * → <main id="main">. Below lg the theme switcher moves to a small footer (the top bar is full).
 * Christmas theme: a thin holly ribbon along the top edge.
 */
import { useState, type ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router';
import { loginHref, useAuth } from '../lib/auth.tsx';
import { ThemeSwitcher, useTheme } from '../lib/theme.tsx';
import { cx } from './cx.ts';
import { Logo } from './Logo.tsx';
import { Menu } from './Menu.tsx';
import { Avatar } from './Avatar.tsx';
import { Button } from './Button.tsx';
import { IconChevronDown, IconLogOut } from './icons.tsx';
import { useToast } from './Toast.tsx';

export interface AppShellProps {
  children: ReactNode;
  /** Extra top-bar content between the nav and the user menu (save status, presence avatars, actions). */
  headerSlot?: ReactNode;
  /** Content width: 'default' 72rem, 'wide' 90rem, 'full' edge to edge. */
  width?: 'default' | 'wide' | 'full';
  /** Hide "My quizzes / Join a game" (e.g. to give the editor more room on small screens). */
  hideNav?: boolean;
  mainClassName?: string;
}

const WIDTHS = { default: 'max-w-6xl', wide: 'max-w-[90rem]', full: 'max-w-none' } as const;

const NAV_LINK =
  'inline-flex min-h-12 items-center rounded-control px-3 text-[0.9375rem] font-semibold text-ink-muted transition-colors hover:bg-ink/[0.05] hover:text-ink';
const NAV_ACTIVE = 'text-ink bg-stage-100';

export function AppShell({ children, headerSlot, width = 'default', hideNav, mainClassName }: AppShellProps) {
  const { user, expired, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const signInHref = loginHref(location.pathname + location.search, { reauth: expired });
  const toast = useToast();
  const { theme } = useTheme();
  const [signingOut, setSigningOut] = useState(false);

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await logout();
      navigate('/', { replace: true });
    } catch {
      toast.error('Sign out failed. Check your connection and try again.');
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <div className="on-light flex min-h-dvh flex-col bg-paper text-ink">
      <a
        href="#main"
        className="sr-only z-[70] rounded-control bg-flare px-4 py-3 font-semibold text-ink focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Skip to main content
      </a>
      <header className="sticky top-0 z-30 border-b border-line bg-surface/95 backdrop-blur supports-[backdrop-filter]:bg-surface/85">
        <div className={cx('mx-auto flex h-16 items-center gap-2 px-3 sm:gap-4 sm:px-6', WIDTHS[width])}>
          <Logo to="/dashboard" size="sm" className="shrink-0 pr-1 [&>span:last-child]:hidden sm:[&>span:last-child]:inline" />
          {!hideNav ? (
            <nav aria-label="Primary" className="flex items-center gap-1">
              <NavLink to="/dashboard" end className={({ isActive }) => cx(NAV_LINK, isActive && NAV_ACTIVE)}>
                My quizzes
              </NavLink>
              <NavLink to="/join" className={({ isActive }) => cx(NAV_LINK, isActive && NAV_ACTIVE)}>
                Join a game
              </NavLink>
            </nav>
          ) : null}
          <div className="ml-auto flex min-w-0 items-center gap-2 sm:gap-3">
            {headerSlot}
            {/* max-lg:hidden (a media variant) is emitted after the switcher's own inline-flex, so it wins below lg.
                A plain `hidden` would lose to inline-flex at equal specificity and show two switchers. */}
            <ThemeSwitcher className="max-lg:hidden" />
            {user && !expired ? (
              <Menu
                label="Account menu"
                triggerVariant="ghost"
                triggerClassName="px-1.5! sm:px-2.5!"
                trigger={
                  <>
                    <Avatar name={user.displayName} id={user.id} size="sm" decorative />
                    <span className="hidden max-w-36 truncate text-[0.9375rem] font-semibold md:inline">{user.displayName}</span>
                    <IconChevronDown size={16} className="hidden text-ink-muted md:inline" />
                  </>
                }
                header={
                  <div className="flex flex-col">
                    <span className="font-semibold">{user.displayName}</span>
                    <span className="truncate text-sm text-ink-muted">{user.email}</span>
                  </div>
                }
                items={[{ label: signingOut ? 'Signing out…' : 'Sign out', icon: <IconLogOut size={18} />, onSelect: handleSignOut, disabled: signingOut }]}
              />
            ) : (
              <Button size="sm" variant={expired ? 'primary' : 'secondary'} to={signInHref}>
                {expired ? 'Sign in again' : 'Sign in'}
              </Button>
            )}
          </div>
        </div>
        {theme === 'christmas' ? (
          /* Festive accent: a thin red/white/green ribbon along the top edge (overlay; no layout, no clicks). */
          <div aria-hidden="true" className="holly-stripe pointer-events-none absolute inset-x-0 top-0 h-1" />
        ) : null}
      </header>
      <main id="main" tabIndex={-1} className={cx('mx-auto w-full flex-1 px-4 py-8 outline-none sm:px-6 sm:py-10', WIDTHS[width], mainClassName)}>
        {children}
      </main>
      {/* Below lg the top bar is full (nav, editor status, avatars), so the theme switcher sits at the end of the page. */}
      <footer className="border-t border-line px-4 py-3 sm:px-6 lg:hidden">
        <div className={cx('mx-auto flex items-center justify-between gap-3', WIDTHS[width])}>
          <span aria-hidden="true" className="text-sm font-semibold text-ink-muted">
            Theme
          </span>
          <ThemeSwitcher />
        </div>
      </footer>
    </div>
  );
}

export interface PageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  /** Right-aligned actions (primary action last). */
  actions?: ReactNode;
  /** Optional back link/breadcrumb above the title. */
  back?: ReactNode;
  className?: string;
}

/** Standard page heading row for authoring pages: h1 + description + actions. */
export function PageHeader({ title, description, actions, back, className }: PageHeaderProps) {
  return (
    <div className={cx('mb-8 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between', className)}>
      <div className="flex min-w-0 flex-col gap-2">
        {back}
        <h1 className="text-[2rem] font-bold leading-tight sm:text-[2.5rem]">{title}</h1>
        {description ? <p className="max-w-2xl text-base text-ink-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap gap-3">{actions}</div> : null}
    </div>
  );
}
