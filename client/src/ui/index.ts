/**
 * Rally UI kit — generic components for authoring and shared screens.
 * Tokens live in client/src/styles.css (@theme). Game visuals live in client/src/game-ui.
 */
export { cx } from './cx.ts';
export * from './icons.tsx';
export { VisuallyHidden, type VisuallyHiddenProps } from './VisuallyHidden.tsx';
export { Spinner, type SpinnerProps } from './Spinner.tsx';
export { PageLoader, type PageLoaderProps } from './PageLoader.tsx';
export {
  Button,
  IconButton,
  buttonClasses,
  iconButtonClasses,
  type ButtonProps,
  type ButtonVariant,
  type ButtonSize,
  type IconButtonProps,
  type IconButtonSize,
  type ButtonStyleOptions,
} from './Button.tsx';
export {
  TextField,
  TextArea,
  Select,
  Checkbox,
  Switch,
  type TextFieldProps,
  type TextAreaProps,
  type SelectProps,
  type SelectOption,
  type CheckboxProps,
  type SwitchProps,
  type FieldMetaProps,
} from './fields.tsx';
export { Card, type CardProps } from './Card.tsx';
export { Badge, type BadgeProps, type BadgeTone } from './Badge.tsx';
export { Skeleton, SkeletonText, type SkeletonProps, type SkeletonTextProps } from './Skeleton.tsx';
export { EmptyState, ErrorState, type EmptyStateProps, type ErrorStateProps } from './states.tsx';
export { Dialog, ConfirmDialog, type DialogProps, type ConfirmDialogProps } from './Dialog.tsx';
export { ToastProvider, useToast, type ToastApi, type ToastOptions, type ToastTone } from './Toast.tsx';
export { CopyField, copyText, type CopyFieldProps } from './CopyField.tsx';
export { Tabs, type TabsProps, type TabItem } from './Tabs.tsx';
export { Avatar, AvatarStack, initialsOf, avatarColorClasses, type AvatarProps, type AvatarStackProps, type AvatarStackPerson, type AvatarSize } from './Avatar.tsx';
export { Menu, type MenuProps, type MenuItem } from './Menu.tsx';
export { Tooltip, type TooltipProps } from './Tooltip.tsx';
export { Logo, LogoMark, type LogoProps, type LogoMarkProps, type LogoSize } from './Logo.tsx';
export { AppShell, PageHeader, type AppShellProps, type PageHeaderProps } from './AppShell.tsx';
export { AuthLayout, type AuthLayoutProps } from './AuthLayout.tsx';
export { useReducedMotion } from './useReducedMotion.ts';
export {
  formatNumber,
  formatOrdinal,
  pluralize,
  formatRelativeTime,
  formatDateTime,
  formatSeconds,
  formatPin,
} from './format.ts';
