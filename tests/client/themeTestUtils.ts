/**
 * Pin the applied theme in client tests through the REAL theme store (client/src/lib/theme.tsx):
 * it pushes a game-theme override, exactly what live game pages do with useGameTheme(), so
 * useTheme() returns it everywhere (server renders included) and tests never depend on today's
 * date or a saved preference. Saved preferences in localStorage are not touched.
 *
 *   beforeEach(() => setTestTheme('christmas'));
 *   afterEach(() => resetTestTheme());
 *   setTestTheme('classic'); // switch mid-test
 */
import type { ThemeName } from '../../shared/theme.ts';
import { pushThemeOverride } from '../../client/src/lib/theme.tsx';

let pop: (() => void) | null = null;

/** Apply `theme` (replaces the previous test theme). */
export function setTestTheme(theme: ThemeName): void {
  pop?.();
  pop = pushThemeOverride(theme);
}

/** Remove the test theme (back to the viewer's theme). */
export function resetTestTheme(): void {
  pop?.();
  pop = null;
}
