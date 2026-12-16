/**
 * Build step: theme-aware fallbacks for Tailwind's opacity-modifier colours on old browsers.
 *
 * Tailwind v4 compiles `bg-stage-800/85` to a static fallback (computed from the DEFAULT @theme
 * value, i.e. Classic) followed by the version that follows the theme:
 *
 *   .bg-stage-800\/85{background-color:#171b3ad9}
 *   @supports (color:color-mix(in lab,red,red)){.bg-stage-800\/85{background-color:color-mix(in oklab,var(--color-stage-800) 85%,transparent)}}
 *
 * Browsers without color-mix() (Chrome < 111, Safari < 16.2, Firefox < 113) only see the static
 * value, so a Christmas page would show Classic tints there. This step reads each theme's colour
 * tokens from the built CSS itself (the `[data-theme=christmas]{--color-…}` block in styles.css) and
 * inserts, right after every static fallback whose token that theme re-values, the theme's own
 * static value scoped to the theme:
 *
 *   .bg-stage-800\/85:where([data-theme=christmas],[data-theme=christmas] *){background-color:#0b3022d9}
 *
 * `:where()` adds no specificity and the rule sits exactly where the static fallback was, so the
 * cascade is unchanged: modern browsers still end on the color-mix() rule, old browsers pick the
 * theme's value under data-theme="christmas" and the Classic value everywhere else.
 *
 * Runs on the final CSS assets (vite build only; the dev server targets modern browsers).
 */
import type { Plugin } from 'vite';

export interface ThemeColorFallbackResult {
  css: string;
  /** Scoped fallback rules inserted. */
  added: number;
  /** Selectors whose color-mix() rule uses a re-valued token but could not be given a fallback. */
  unresolved: string[];
}

/** Theme name → (colour token name without `--color-` → #rrggbbaa). */
export type ThemeColors = Map<string, Map<string, string>>;

const SUPPORTS_COLOR_MIX = /@supports\s*\(\s*color\s*:\s*color-mix\(\s*in\s+lab\s*,\s*red\s*,\s*red\s*\)\s*\)\s*\{/g;
const THEME_BLOCK = /(?<=^|[{}])\s*\[data-theme=(["']?)([\w-]+)\1\]\s*\{([^{}]*)\}/g;
const COLOR_TOKEN = /--color-([\w-]+)\s*:\s*([^;]+)/g;
const COLOR_MIX_VALUE =
  /^color-mix\(\s*in\s+[\w-]+\s*,\s*var\(\s*--color-([\w-]+)\s*\)\s+([\d.]+)%\s*,\s*transparent\s*\)\s*(!important)?$/i;

/** `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa` → `#rrggbbaa` (lower case); anything else → null. */
export function normalizeHex(value: string): string | null {
  const m = /^#([0-9a-f]{3,8})$/i.exec(value.trim());
  if (!m) return null;
  let hex = m[1].toLowerCase();
  if (hex.length === 3 || hex.length === 4) hex = [...hex].map((c) => c + c).join('');
  if (hex.length === 6) hex += 'ff';
  return hex.length === 8 ? `#${hex}` : null;
}

/** The colour mixed with `transparent` at `percent`: same RGB, alpha scaled (what Tailwind's fallback computes). */
export function withAlpha(hex8: string, percent: number): string {
  const alpha = parseInt(hex8.slice(7, 9), 16) / 255;
  const scaled = Math.round(Math.min(1, Math.max(0, alpha * (percent / 100))) * 255);
  return `${hex8.slice(0, 7)}${scaled.toString(16).padStart(2, '0')}`;
}

/** Reads every `[data-theme=NAME]{…}` token block: the hex colour tokens each theme re-values. */
export function parseThemeColors(css: string, into: ThemeColors = new Map()): ThemeColors {
  for (const block of css.matchAll(THEME_BLOCK)) {
    const theme = block[2];
    const colors = into.get(theme) ?? new Map<string, string>();
    for (const decl of block[3].matchAll(COLOR_TOKEN)) {
      const hex = normalizeHex(decl[2]);
      if (hex) colors.set(decl[1], hex);
    }
    if (colors.size) into.set(theme, colors);
  }
  return into;
}

/** Splits a selector list or declaration block on top-level separators (ignores escapes, parens, strings). */
function splitTopLevel(text: string, separator: ',' | ';'): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === separator && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** Adds `:where([data-theme=X],[data-theme=X] *)` to the subject of every selector (before a pseudo-element). */
export function scopeToTheme(selectorList: string, theme: string): string {
  const scope = `:where([data-theme=${theme}],[data-theme=${theme}] *)`;
  return splitTopLevel(selectorList, ',')
    .map((selector) => {
      let depth = 0;
      for (let i = 0; i < selector.length - 1; i++) {
        const c = selector[i];
        if (c === '\\') {
          i++;
          continue;
        }
        if (c === '(' || c === '[') depth++;
        else if (c === ')' || c === ']') depth--;
        else if (depth === 0 && c === ':' && selector[i + 1] === ':') return selector.slice(0, i) + scope + selector.slice(i);
      }
      return selector + scope;
    })
    .join(',');
}

/** The static rule `SEL{DECLS}` that ends right before `end` (the `}` is at end - 1), or null. */
function ruleEndingAt(css: string, end: number): { selector: string; body: string; start: number } | null {
  let i = end - 1;
  while (i >= 0 && /\s/.test(css[i])) i--;
  if (css[i] !== '}') return null;
  const close = i;
  const open = css.lastIndexOf('{', close);
  if (open < 0 || css.slice(open + 1, close).includes('}')) return null;
  let s = open - 1;
  while (s >= 0 && css[s] !== '{' && css[s] !== '}' && css[s] !== ';') s--;
  const selector = css.slice(s + 1, open).trim();
  if (!selector || selector.startsWith('@')) return null;
  return { selector, body: css.slice(open + 1, close), start: s + 1 };
}

function declarations(body: string): Array<[prop: string, value: string]> {
  return splitTopLevel(body, ';').flatMap((decl) => {
    const colon = decl.indexOf(':');
    return colon > 0 ? [[decl.slice(0, colon).trim(), decl.slice(colon + 1).trim()] as [string, string]] : [];
  });
}

/**
 * Inserts theme-scoped static fallbacks after every Tailwind color-mix() fallback pair whose token a
 * theme re-values. `themes` defaults to the `[data-theme=…]` token blocks found in `css` itself.
 */
export function addThemeColorFallbacks(css: string, themes: ThemeColors = parseThemeColors(css)): ThemeColorFallbackResult {
  const result: ThemeColorFallbackResult = { css, added: 0, unresolved: [] };
  if (!themes.size) return result;
  const insertions: Array<{ at: number; text: string }> = [];

  for (const match of css.matchAll(SUPPORTS_COLOR_MIX)) {
    const at = match.index;
    const bodyStart = at + match[0].length;
    // The @supports block must hold exactly one plain rule: `SEL{DECLS}`.
    const open = css.indexOf('{', bodyStart);
    const close = css.indexOf('}', open);
    const blockEnd = css.indexOf('}', close + 1);
    if (open < 0 || close < 0 || blockEnd < 0 || css.slice(close + 1, blockEnd).trim()) continue;
    const twinSelector = css.slice(bodyStart, open).trim();
    if (!twinSelector || twinSelector.includes('{') || twinSelector.startsWith('@')) continue;

    // Twin declarations that use a token some theme re-values.
    const themed = declarations(css.slice(open + 1, close)).flatMap(([prop, value]) => {
      const m = COLOR_MIX_VALUE.exec(value);
      if (!m) return [];
      const token = m[1];
      if (![...themes.values()].some((colors) => colors.has(token))) return [];
      return [{ prop, token, percent: Number(m[2]), important: m[3] ? '!important' : '' }];
    });
    if (!themed.length) continue;

    const fallback = ruleEndingAt(css, at);
    if (!fallback || fallback.selector !== twinSelector) {
      result.unresolved.push(twinSelector);
      continue;
    }
    const staticValues = new Map(declarations(fallback.body).map(([p, v]) => [p, normalizeHex(v.replace(/!important$/i, ''))]));

    for (const [theme, colors] of themes) {
      const decls = themed.flatMap(({ prop, token, percent, important }) => {
        const base = colors.get(token);
        if (!base) return [];
        const value = withAlpha(base, percent);
        return staticValues.get(prop) === value ? [] : [`${prop}:${value}${important}`];
      });
      if (decls.length) {
        insertions.push({ at, text: `${scopeToTheme(twinSelector, theme)}{${decls.join(';')}}` });
        result.added++;
      }
    }
  }

  if (!insertions.length) return result;
  let out = '';
  let last = 0;
  for (const { at, text } of insertions) {
    out += css.slice(last, at) + text;
    last = at;
  }
  result.css = out + css.slice(last);
  return result;
}

/**
 * Vite plugin (build only): applies addThemeColorFallbacks to every emitted CSS file, using the theme
 * token blocks found across all of them. Warns about color-mix() rules it could not cover.
 */
export function themeColorFallbacks(): Plugin {
  return {
    name: 'rally:theme-color-fallbacks',
    apply: 'build',
    generateBundle(_options, bundle) {
      const assets = Object.values(bundle).flatMap((file) =>
        file.type === 'asset' && file.fileName.endsWith('.css')
          ? [{ file, css: typeof file.source === 'string' ? file.source : new TextDecoder().decode(file.source) }]
          : [],
      );
      const themes: ThemeColors = new Map();
      for (const { css } of assets) parseThemeColors(css, themes);
      for (const { file, css } of assets) {
        const { css: next, added, unresolved } = addThemeColorFallbacks(css, themes);
        if (added) file.source = next;
        for (const selector of unresolved) this.warn(`${file.fileName}: no theme fallback for the color-mix() rule ${selector}`);
      }
    },
  };
}
