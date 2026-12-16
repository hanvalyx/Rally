/**
 * Build step scripts/lib/themeColorFallbacks.ts: browsers without color-mix() get each theme's own
 * static colour for opacity-modifier utilities, in the same cascade position as Tailwind's fallback.
 * Fixtures use the exact shape of the minified production CSS (vite build).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  addThemeColorFallbacks,
  normalizeHex,
  parseThemeColors,
  scopeToTheme,
  withAlpha,
} from '../scripts/lib/themeColorFallbacks.ts';

const SUP = '@supports (color:color-mix(in lab,red,red))';
const XMAS = ':where([data-theme=christmas],[data-theme=christmas] *)';
const THEME_LAYER =
  '@layer theme{:root,:host{--color-stage-800:#171b3a;--color-flare:#ffd23f;--color-white:#fff}' +
  '[data-theme=christmas]{--font-sans:"Nunito Variable", sans-serif;--color-stage-800:#0b3022;--color-flare:#ffd23f;--color-opt-b:#3cba60;--color-ink:#14261c;--radius-tile:1.5rem}}';

/** One Tailwind opacity-modifier utility exactly as the build emits it. */
const pair = (sel: string, prop: string, fallback: string, token: string, pct: number, spaced = false) =>
  `${sel}{${prop}:${fallback}}${SUP}{${sel}{${prop}:color-mix(in oklab,${spaced ? ' ' : ''}var(--color-${token}) ${pct}%,${spaced ? ' ' : ''}transparent)}}`;

describe('colour helpers', () => {
  it('normalizes hex colours to #rrggbbaa', () => {
    expect(normalizeHex('#fff')).toBe('#ffffffff');
    expect(normalizeHex('#fff3')).toBe('#ffffff33');
    expect(normalizeHex('#0B3022')).toBe('#0b3022ff');
    expect(normalizeHex('#0b3022d9')).toBe('#0b3022d9');
    expect(normalizeHex('oklch(70% 0.1 150)')).toBeNull();
    expect(normalizeHex('#12345')).toBeNull();
  });

  it('scales alpha like Tailwind\'s static fallback (color-mix with transparent)', () => {
    expect(withAlpha('#171b3aff', 85)).toBe('#171b3ad9'); // the Classic value Tailwind emits for bg-stage-800/85
    expect(withAlpha('#171b3aff', 60)).toBe('#171b3a99');
    expect(withAlpha('#ffffffff', 7)).toBe('#ffffff12'); // bg-white/[0.07]
    expect(withAlpha('#0b302280', 50)).toBe('#0b302240'); // a token that already has alpha
  });

  it('reads the colour tokens of every [data-theme=…] block (and nothing else)', () => {
    const themes = parseThemeColors(`${THEME_LAYER}:where([data-theme=christmas]) body{--color-ink:#000}[data-theme=christmas] .x{--color-ink:#000}`);
    expect([...themes.keys()]).toEqual(['christmas']);
    expect(Object.fromEntries(themes.get('christmas')!)).toEqual({
      'stage-800': '#0b3022ff',
      flare: '#ffd23fff',
      'opt-b': '#3cba60ff',
      ink: '#14261cff',
    });
  });

  it('scopes every selector of a list to the theme, before any pseudo-element', () => {
    expect(scopeToTheme('.a', 'christmas')).toBe(`.a${XMAS}`);
    expect(scopeToTheme('.hover\\:bg-ink\\/10:hover', 'christmas')).toBe(`.hover\\:bg-ink\\/10:hover${XMAS}`);
    expect(scopeToTheme('.a:where(.stage,.stage *),.b::placeholder', 'christmas')).toBe(`.a:where(.stage,.stage *)${XMAS},.b${XMAS}::placeholder`);
    expect(scopeToTheme('.x\\:\\:y', 'christmas')).toBe(`.x\\:\\:y${XMAS}`); // escaped colons are part of the class
  });
});

describe('addThemeColorFallbacks', () => {
  it('inserts the theme value right after the static fallback, before the color-mix() rule', () => {
    const css = `${THEME_LAYER}@layer utilities{.p-2{padding:.5rem}${pair('.bg-stage-800\\/85', 'background-color', '#171b3ad9', 'stage-800', 85)}.z{z-index:1}}`;
    const { css: out, added, unresolved } = addThemeColorFallbacks(css);
    expect(added).toBe(1);
    expect(unresolved).toEqual([]);
    expect(out).toContain(
      `.bg-stage-800\\/85{background-color:#171b3ad9}` +
        `.bg-stage-800\\/85${XMAS}{background-color:#0b3022d9}` +
        `${SUP}{.bg-stage-800\\/85{background-color:color-mix(in oklab,var(--color-stage-800) 85%,transparent)}}`,
    );
    // Nothing else changes.
    expect(out.replace(`.bg-stage-800\\/85${XMAS}{background-color:#0b3022d9}`, '')).toBe(css);
  });

  it('covers variants, media queries, custom properties and !important', () => {
    const css =
      THEME_LAYER +
      `@media (hover:hover){${pair('.hover\\:bg-ink\\/10:hover', 'background-color', '#0f12291a', 'ink', 10)}}` +
      pair('.ring-ink\\/10', '--tw-ring-color', '#0f12291a', 'ink', 10, true) +
      `.border-opt-b\\/70\\!{border-color:#2f5beab3!important}${SUP}{.border-opt-b\\/70\\!{border-color:color-mix(in oklab,var(--color-opt-b) 70%,transparent)!important}}`;
    const { css: out, added } = addThemeColorFallbacks(css);
    expect(added).toBe(3);
    expect(out).toContain(`@media (hover:hover){.hover\\:bg-ink\\/10:hover{background-color:#0f12291a}.hover\\:bg-ink\\/10:hover${XMAS}{background-color:#14261c1a}${SUP}`);
    expect(out).toContain(`.ring-ink\\/10${XMAS}{--tw-ring-color:#14261c1a}${SUP}`);
    expect(out).toContain(`.border-opt-b\\/70\\!${XMAS}{border-color:#3cba60b3!important}${SUP}`);
  });

  it('skips tokens the theme does not re-value or re-values to the same colour', () => {
    const css = THEME_LAYER + pair('.bg-white\\/10', 'background-color', '#ffffff1a', 'white', 10) + pair('.ring-flare\\/20', '--tw-ring-color', '#ffd23f33', 'flare', 20, true);
    expect(addThemeColorFallbacks(css)).toEqual({ css, added: 0, unresolved: [] });
  });

  it('reports a color-mix() rule it cannot pair with its static fallback', () => {
    const css = `${THEME_LAYER}.other{color:red}${SUP}{.bg-stage-800\\/60{background-color:color-mix(in oklab,var(--color-stage-800) 60%,transparent)}}`;
    const { css: out, added, unresolved } = addThemeColorFallbacks(css);
    expect(out).toBe(css);
    expect(added).toBe(0);
    expect(unresolved).toEqual(['.bg-stage-800\\/60']);
  });

  it('is a no-op without theme token blocks', () => {
    const css = pair('.bg-stage-800\\/85', 'background-color', '#171b3ad9', 'stage-800', 85);
    expect(addThemeColorFallbacks(css)).toEqual({ css, added: 0, unresolved: [] });
  });
});

describe('wiring', () => {
  const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8');

  it('vite build runs the step', () => {
    expect(read('vite.config.ts')).toMatch(/plugins: \[react\(\), tailwindcss\(\), themeColorFallbacks\(\)\]/);
  });

  it('every Christmas colour token in styles.css is a hex colour (so the step can compute its fallback)', () => {
    const css = read('client/src/styles.css');
    const block = css.slice(css.indexOf('[data-theme="christmas"] {'));
    const body = block.slice(0, block.indexOf('\n  }'));
    const values = [...body.matchAll(/--color-[\w-]+:\s*([^;]+);/g)].map((m) => m[1].trim());
    expect(values.length).toBeGreaterThan(40);
    for (const v of values) expect(normalizeHex(v), v).not.toBeNull();
  });
});
