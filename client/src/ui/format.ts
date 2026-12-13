/** Display formatting helpers shared by authoring and game screens (English UI). */

const numberFmt = new Intl.NumberFormat('en');
const ordinalRules = new Intl.PluralRules('en', { type: 'ordinal' });
const ORDINAL_SUFFIX: Record<string, string> = { one: 'st', two: 'nd', few: 'rd', other: 'th' };
const relFmt = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
const dateTimeFmt = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });
const dateFmt = new Intl.DateTimeFormat('en', { dateStyle: 'medium' });

/** 12345 → "12,345" */
export function formatNumber(n: number): string {
  return numberFmt.format(n);
}

/** 1 → "1st", 22 → "22nd" */
export function formatOrdinal(n: number): string {
  return `${n}${ORDINAL_SUFFIX[ordinalRules.select(n)] ?? 'th'}`;
}

/** pluralize(1, 'question') → "1 question"; pluralize(3, 'person', 'people') → "3 people" */
export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${formatNumber(count)} ${count === 1 ? singular : plural}`;
}

/** Epoch ms → "5 minutes ago", "yesterday", "in 2 hours". */
export function formatRelativeTime(epochMs: number, now = Date.now()): string {
  const diffSec = Math.round((epochMs - now) / 1000);
  const abs = Math.abs(diffSec);
  if (abs < 45) return 'just now';
  if (abs < 45 * 60) return relFmt.format(Math.round(diffSec / 60), 'minute');
  if (abs < 22 * 3600) return relFmt.format(Math.round(diffSec / 3600), 'hour');
  if (abs < 6 * 86400) return relFmt.format(Math.round(diffSec / 86400), 'day');
  return dateFmt.format(epochMs);
}

/** Epoch ms → "Dec 11, 2026, 3:47 PM" */
export function formatDateTime(epochMs: number): string {
  return dateTimeFmt.format(epochMs);
}

/** ms → "1.8 s" (for average response times). */
export function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`;
}

/** "482913" → "482 913" (easier to read aloud and from a distance). */
export function formatPin(pin: string): string {
  return pin.length === 6 ? `${pin.slice(0, 3)} ${pin.slice(3)}` : pin;
}
