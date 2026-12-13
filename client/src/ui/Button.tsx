/**
 * Button + IconButton.
 *
 * Visual signature: primary and secondary buttons are "buzzer keys" — a 2px ink
 * outline sitting on a solid ledge (shadow-key) that presses down on click.
 * Every size has a ≥48px hit target (sm draws at 40px and extends its hit area).
 * Inside a `.stage` container the variants switch to their dark-surface styles.
 *
 * Render modes:
 *   <Button onClick>          → <button type="button">
 *   <Button to="/path">       → react-router <Link>
 *   <Button href="/file.csv"> → plain <a> (downloads, server routes, external links)
 */
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { Link } from 'react-router';
import { cx } from './cx.ts';
import { Spinner } from './Spinner.tsx';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg' | 'xl';

const BASE =
  'relative inline-flex items-center justify-center select-none whitespace-nowrap rounded-control ' +
  'transition-[transform,box-shadow,background-color,color,border-color] duration-100 ease-out ' +
  'disabled:cursor-not-allowed disabled:opacity-55 aria-disabled:cursor-not-allowed aria-disabled:opacity-55';

// sm draws at 40px but its ::before extends the hit area to 48px. (Weights live here, not in BASE,
// so no two classes set the same property.)
const SIZES: Record<ButtonSize, string> = {
  sm: "h-10 gap-1.5 px-3.5 text-sm font-semibold before:absolute before:-inset-1 before:content-['']",
  md: 'h-12 gap-2 px-5 text-[0.9375rem] font-semibold',
  lg: 'h-14 gap-2.5 px-6 text-base font-semibold',
  xl: 'h-16 gap-3 px-8 text-lg font-display font-bold tracking-tight',
};

const PRESS = 'active:translate-y-[2px] disabled:translate-y-0';

const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    `border-2 border-ink bg-flare text-ink shadow-key hover:bg-flare-strong active:shadow-key-pressed ${PRESS} ` +
    'stage:border-flare stage:shadow-key-stage',
  secondary:
    `border-2 border-ink bg-surface text-ink shadow-key hover:bg-paper active:shadow-key-pressed ${PRESS} ` +
    'stage:border-stage-300 stage:bg-stage-800 stage:text-white stage:shadow-key-stage stage:hover:bg-stage-700',
  ghost:
    'border-2 border-transparent text-ink hover:bg-ink/[0.06] active:bg-ink/10 ' +
    'stage:text-white stage:hover:bg-white/10 stage:active:bg-white/15',
  danger:
    'border-2 border-bad-strong bg-bad text-white shadow-[0_3px_0_0_var(--color-bad-strong)] hover:bg-bad-strong ' +
    `active:shadow-[0_1px_0_0_var(--color-bad-strong)] ${PRESS}`,
};

export interface ButtonStyleOptions {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
  className?: string;
}

/**
 * Class string for anything that should look like a Button (e.g. a <label> wrapping a file input).
 * Classes are concatenated (no tailwind-merge): to override something the size/variant already
 * sets, use Tailwind v4's important modifier, e.g. className="h-20! px-3!".
 */
export function buttonClasses({ variant = 'secondary', size = 'md', fullWidth, className }: ButtonStyleOptions = {}): string {
  return cx(BASE, SIZES[size], VARIANTS[variant], fullWidth && 'w-full', className);
}

interface ButtonOwnProps extends ButtonStyleOptions {
  /** Shows a spinner, sets aria-busy and disables the button. */
  loading?: boolean;
  /** Optional text that replaces the label while loading (e.g. "Saving…"). */
  loadingText?: ReactNode;
  /** Leading icon (decorative; e.g. <IconPlus />). */
  icon?: ReactNode;
  /** Trailing icon. */
  iconRight?: ReactNode;
  children?: ReactNode;
}

export type ButtonAsButtonProps = ButtonOwnProps &
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'children'> & {
    to?: undefined;
    href?: undefined;
    ref?: Ref<HTMLButtonElement>;
  };

export type ButtonAsLinkProps = ButtonOwnProps &
  Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'className' | 'children' | 'href'> & {
    /** Client-side route (react-router Link). */
    to: string;
    href?: undefined;
    replace?: boolean;
    state?: unknown;
    disabled?: boolean;
    ref?: Ref<HTMLAnchorElement>;
  };

export type ButtonAsAnchorProps = ButtonOwnProps &
  Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'className' | 'children'> & {
    /** Plain anchor (downloads, server-rendered routes, external links). */
    href: string;
    to?: undefined;
    disabled?: boolean;
    ref?: Ref<HTMLAnchorElement>;
  };

export type ButtonProps = ButtonAsButtonProps | ButtonAsLinkProps | ButtonAsAnchorProps;

function Content({ loading, loadingText, icon, iconRight, children, size }: ButtonOwnProps) {
  const spinnerSize = size === 'sm' ? 16 : size === 'xl' ? 24 : 20;
  return (
    <>
      {loading ? <Spinner size={spinnerSize} /> : icon ? <span className="inline-flex shrink-0">{icon}</span> : null}
      {loading && loadingText ? loadingText : children}
      {iconRight && !loading ? <span className="inline-flex shrink-0">{iconRight}</span> : null}
    </>
  );
}

export function Button(props: ButtonProps) {
  const { variant = 'secondary', size = 'md', fullWidth, className, loading, loadingText, icon, iconRight, children } = props;
  const classes = buttonClasses({ variant, size, fullWidth, className });
  const content = (
    <Content loading={loading} loadingText={loadingText} icon={icon} iconRight={iconRight} size={size}>
      {children}
    </Content>
  );

  if (props.to !== undefined) {
    const {
      to, replace, state, disabled, ref,
      variant: _v, size: _s, fullWidth: _f, className: _c, loading: _l, loadingText: _lt, icon: _i, iconRight: _ir, children: _ch,
      ...rest
    } = props;
    if (disabled || loading) {
      // A disabled link is not focusable/clickable; render an inert span with the same look.
      return (
        <span className={classes} aria-disabled="true" aria-busy={loading || undefined}>
          {content}
        </span>
      );
    }
    return (
      <Link to={to} replace={replace} state={state} ref={ref} className={classes} {...rest}>
        {content}
      </Link>
    );
  }

  if (props.href !== undefined) {
    const {
      href, disabled, ref,
      variant: _v, size: _s, fullWidth: _f, className: _c, loading: _l, loadingText: _lt, icon: _i, iconRight: _ir, children: _ch,
      ...rest
    } = props;
    if (disabled || loading) {
      return (
        <span className={classes} aria-disabled="true" aria-busy={loading || undefined}>
          {content}
        </span>
      );
    }
    return (
      <a href={href} ref={ref} className={classes} {...rest}>
        {content}
      </a>
    );
  }

  const {
    type = 'button', disabled, ref,
    variant: _v, size: _s, fullWidth: _f, className: _c, loading: _l, loadingText: _lt, icon: _i, iconRight: _ir, children: _ch,
    to: _to, href: _href,
    ...rest
  } = props;
  return (
    <button type={type} ref={ref} className={classes} disabled={disabled || loading} aria-busy={loading || undefined} {...rest}>
      {content}
    </button>
  );
}

// ---------------------------------------------------------------------------
// IconButton
// ---------------------------------------------------------------------------

export type IconButtonSize = 'sm' | 'md' | 'lg';

const ICON_SIZES: Record<IconButtonSize, string> = {
  sm: "h-10 w-10 before:absolute before:-inset-1 before:content-['']",
  md: 'h-12 w-12',
  lg: 'h-14 w-14',
};

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'aria-label'> {
  /** Required accessible name (also shown as a native tooltip). */
  label: string;
  /** The icon element, e.g. <IconTrash />. */
  icon: ReactNode;
  variant?: ButtonVariant;
  size?: IconButtonSize;
  loading?: boolean;
  /** Set false to suppress the native title tooltip. */
  showTitle?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

/** Class string for a square icon-only control (e.g. a custom trigger). */
export function iconButtonClasses({ variant = 'ghost', size = 'md', className }: { variant?: ButtonVariant; size?: IconButtonSize; className?: string } = {}): string {
  return cx(BASE, VARIANTS[variant], ICON_SIZES[size], 'shrink-0 p-0 font-semibold', className);
}

/** Square icon-only button. `label` is mandatory so it is never unlabelled. */
export function IconButton({
  label,
  icon,
  variant = 'ghost',
  size = 'md',
  loading,
  showTitle = true,
  className,
  type = 'button',
  disabled,
  ref,
  ...rest
}: IconButtonProps) {
  return (
    <button
      type={type}
      ref={ref}
      aria-label={label}
      title={showTitle ? label : undefined}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={iconButtonClasses({ variant, size, className })}
      {...rest}
    >
      {loading ? <Spinner size={size === 'sm' ? 16 : 20} /> : icon}
    </button>
  );
}
