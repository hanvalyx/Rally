/**
 * Visual themes. 'classic' is Rally's original look; 'christmas' is the festive look
 * (red/green/gold, snow, Santa). A viewer's PREFERENCE may also be 'auto', which follows the season.
 *
 * Where the theme comes from:
 *  - Authoring screens / home page: the viewer's saved preference (localStorage), else the server
 *    default (PublicConfig.defaultTheme, env DEFAULT_THEME = auto | classic | christmas).
 *  - Live games: the theme the host had when starting the game is stored with the session and sent in
 *    every game view (StageView.theme / PlayerView.theme) and in JoinLookup.theme, so the projector and
 *    every player's phone show the same look.
 */
export const THEMES = ['classic', 'christmas'] as const;
export type ThemeName = (typeof THEMES)[number];
export type ThemePreference = ThemeName | 'auto';

export const THEME_PREFERENCES: readonly ThemePreference[] = ['auto', 'classic', 'christmas'];

export function isThemeName(v: unknown): v is ThemeName {
  return v === 'classic' || v === 'christmas';
}

export function isThemePreference(v: unknown): v is ThemePreference {
  return v === 'auto' || isThemeName(v);
}

/** 'auto' resolves to Christmas from 1 December to 6 January (inclusive, local date), else Classic. */
export function seasonalTheme(date: Date = new Date()): ThemeName {
  const month = date.getMonth(); // 0 = January
  const day = date.getDate();
  if (month === 11) return 'christmas';
  if (month === 0 && day <= 6) return 'christmas';
  return 'classic';
}

export function resolveTheme(pref: ThemePreference | null | undefined, date: Date = new Date()): ThemeName {
  if (pref === 'classic' || pref === 'christmas') return pref;
  return seasonalTheme(date);
}

export const THEME_LABELS: Record<ThemePreference, string> = {
  auto: 'Automatic (by season)',
  classic: 'Classic',
  christmas: 'Christmas',
};
