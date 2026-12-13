/**
 * Avatar (initials on a deterministic colour) and AvatarStack (editor presence).
 * Colours come from the answer palette with their paired text colour (≥ 5:1).
 */
import { cx } from './cx.ts';

const PALETTE = [
  'bg-opt-a text-on-opt-a',
  'bg-opt-b text-on-opt-b',
  'bg-opt-c text-on-opt-c',
  'bg-opt-d text-on-opt-d',
  'bg-opt-e text-on-opt-e',
  'bg-opt-f text-on-opt-f',
] as const;

/** Stable 32-bit FNV-1a hash → palette index. */
function hashIndex(seed: string, mod: number): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % mod;
}

/** Up to two initials from a display name ("Ada Lovelace" → "AL", "ada" → "A"). */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const first = Array.from(words[0])[0] ?? '';
  const last = words.length > 1 ? (Array.from(words[words.length - 1])[0] ?? '') : '';
  return (first + last).toUpperCase() || '?';
}

/** Background/text classes for a seed (use the user id so colours are stable across renames). */
export function avatarColorClasses(seed: string): string {
  return PALETTE[hashIndex(seed, PALETTE.length)];
}

export type AvatarSize = 'xs' | 'sm' | 'md' | 'lg';
const SIZES: Record<AvatarSize, string> = {
  xs: 'h-6 w-6 text-[0.625rem]',
  sm: 'h-8 w-8 text-xs',
  md: 'h-10 w-10 text-sm',
  lg: 'h-12 w-12 text-base',
};

export interface AvatarProps {
  name: string;
  /** Seed for the colour (default: name). Pass the user id. */
  id?: string;
  size?: AvatarSize;
  /** Draw a ring so overlapping avatars separate (used by AvatarStack). */
  ring?: boolean;
  /** Decorative when the name is already shown next to it. */
  decorative?: boolean;
  className?: string;
}

export function Avatar({ name, id, size = 'md', ring, decorative, className }: AvatarProps) {
  return (
    <span
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : name}
      aria-hidden={decorative || undefined}
      title={decorative ? undefined : name}
      className={cx(
        'inline-flex shrink-0 select-none items-center justify-center rounded-full font-bold leading-none',
        SIZES[size],
        avatarColorClasses(id ?? name),
        ring && 'ring-2 ring-surface stage:ring-stage-900',
        className,
      )}
    >
      <span aria-hidden="true">{initialsOf(name)}</span>
    </span>
  );
}

export interface AvatarStackPerson {
  id: string;
  name: string;
}

export interface AvatarStackProps {
  people: readonly AvatarStackPerson[];
  /** Max avatars before collapsing into "+N" (default 4). */
  max?: number;
  size?: AvatarSize;
  /** Accessible prefix, e.g. "Editing now". */
  label?: string;
  className?: string;
}

/** Overlapping avatars with a "+N" overflow. The whole group has one readable label. */
export function AvatarStack({ people, max = 4, size = 'sm', label = 'People here', className }: AvatarStackProps) {
  if (people.length === 0) return null;
  const shown = people.slice(0, max);
  const hidden = people.slice(max);
  const names = people.map((p) => p.name).join(', ');
  return (
    <div role="group" aria-label={`${label}: ${names}`} className={cx('flex items-center', className)}>
      <ul className="flex -space-x-2" aria-hidden="true">
        {shown.map((p) => (
          <li key={p.id} title={p.name}>
            <Avatar name={p.name} id={p.id} size={size} ring decorative />
          </li>
        ))}
        {hidden.length > 0 ? (
          <li title={hidden.map((p) => p.name).join(', ')}>
            <span
              className={cx(
                'inline-flex items-center justify-center rounded-full bg-ink font-bold text-white ring-2 ring-surface',
                'stage:bg-white stage:text-ink stage:ring-stage-900',
                SIZES[size],
              )}
            >
              +{hidden.length}
            </span>
          </li>
        ) : null}
      </ul>
    </div>
  );
}
