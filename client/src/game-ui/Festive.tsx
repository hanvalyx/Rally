/**
 * Festive decorations for Rally's "Butter & Holly" holiday theme (the 'christmas' theme in
 * shared/theme.ts). Callers only render them when useTheme().theme is 'christmas'
 * (StageBackground, JoinBanner, Podium, HomePage); the classic theme shows none of them.
 *
 *   <Snowfall />      gentle CSS snow behind content (absolute, fills the nearest positioned parent)
 *   <StringLights />  a garland of round bulbs along the top edge (absolute, top of the parent)
 *   <HollySprig />    a small holly-and-berries corner ornament
 *   <Twinkle />       Rally's first mascot: a chubby butter-yellow star in a Santa hat. No longer shown
 *                     by the app (the cartoon Santa in ./SantaHost.tsx hosts now); kept for the API.
 *
 * All of them are decorative: aria-hidden, pointer-events: none, never focusable. Twinkle can be
 * given a `title` to become a labelled image instead. Motion (falling snow, twinkling bulbs,
 * Twinkle's sway/hop) only runs when the user has not asked to reduce motion; otherwise snow
 * becomes a few still flakes, bulbs glow steadily and Twinkle stands still. Animations use
 * transform/opacity only and node counts stay small for old phones. Styles: ./festive.css.
 */
import { useId, useMemo, type CSSProperties, type SVGProps } from 'react';
import { cx } from '../ui/cx.ts';
import './festive.css';

/** Deterministic pseudo-random in [0, 1): identical on server and client (no hydration drift). */
function rand(seed: number): number {
  const x = Math.sin(seed * 9301 + 49297) * 233280;
  return x - Math.floor(x);
}

const round = (n: number, digits = 2) => Number(n.toFixed(digits));

// ---------------------------------------------------------------------------
// Snowfall
// ---------------------------------------------------------------------------

export interface SnowfallProps {
  /** Number of falling flakes (default 28, clamped to 0–40). Use fewer on busy screens. */
  count?: number;
  /** Flakes that stay on screen, motionless, when reduced motion is requested (default 8; 0 = none). */
  staticCount?: number;
  className?: string;
}

/**
 * Soft round snowflakes of varied size, speed and drift, falling behind content. Positions are
 * deterministic and every flake starts mid-fall (negative delays), so there is no empty first second.
 * Place inside a positioned element; it covers it (capped at one screen height) and clips itself.
 */
export function Snowfall({ count = 28, staticCount = 8, className }: SnowfallProps) {
  const n = Math.max(0, Math.min(40, Math.round(count)));
  const flakes = useMemo(
    () =>
      Array.from({ length: n }, (_, i) => {
        const bokeh = i % 9 === 4; // an occasional big, faint, out-of-focus flake
        const size = bokeh ? 12 + Math.round(rand(i + 3) * 4) : 3 + Math.round(rand(i + 1) * 5);
        const duration = (bokeh ? 15 : 9) + rand(i + 17) * 8 - size * 0.25;
        return {
          id: i,
          style: {
            '--flake-x': `${round(rand(i + 11) * 100)}%`,
            '--flake-size': `${size}px`,
            '--flake-dur': `${round(duration)}s`,
            '--flake-delay': `${round(-rand(i + 23) * duration)}s`,
            '--flake-sway': `${Math.round((rand(i + 29) - 0.5) * 56)}px`,
            '--flake-o': `${round(bokeh ? 0.16 + rand(i + 31) * 0.1 : 0.32 + rand(i + 31) * 0.38)}`,
            '--flake-rest': `${round(6 + rand(i + 37) * 84)}%`,
          } as CSSProperties,
        };
      }),
    [n],
  );
  if (n === 0) return null;
  return (
    <div aria-hidden="true" className={cx('festive-snow', className)}>
      {flakes.map((f) => (
        <span key={f.id} className={cx('festive-flake', f.id < staticCount && 'festive-flake--rest')} style={f.style} />
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// String lights
// ---------------------------------------------------------------------------

export interface StringLightsProps {
  /** Bulbs across a wide screen (default 14, clamped 4–24). Phones (< 640px) show about half. */
  count?: number;
  className?: string;
}

const BULB_COLOURS = ['var(--festive-bulb-1)', 'var(--festive-bulb-2)', 'var(--festive-bulb-3)', 'var(--festive-bulb-4)', 'var(--festive-bulb-5)'];

function LightString({ count, variant }: { count: number; variant: 'narrow' | 'wide' }) {
  // Scalloped wire: peaks at the top edge between bulbs, dips (to half the height) at each bulb.
  let d = 'M0 2';
  for (let i = 0; i < count; i++) d += `Q${i * 60 + 30} 26 ${(i + 1) * 60} 2`;
  return (
    <div className={cx('festive-lights__set', `festive-lights__set--${variant}`)}>
      <svg className="festive-lights__wire" viewBox={`0 0 ${count * 60} 28`} preserveAspectRatio="none" focusable="false">
        <path d={d} />
      </svg>
      {Array.from({ length: count }, (_, i) => (
        <span
          key={i}
          className="festive-bulb"
          style={
            {
              left: `${round(((i + 0.5) / count) * 100, 3)}%`,
              '--bulb': BULB_COLOURS[i % BULB_COLOURS.length],
              '--bulb-tilt': `${i % 2 ? 9 : -9}deg`,
              '--bulb-dur': `${round(2.2 + rand(i + 9) * 1.8)}s`,
              '--bulb-delay': `${round(-rand(i + 5) * 3)}s`,
            } as CSSProperties
          }
        >
          <svg viewBox="0 0 16 24" focusable="false">
            <rect className="festive-bulb__cap" x="4.5" y="0" width="7" height="6.5" rx="1.6" />
            <path className="festive-bulb__glass" d="M8 5.5C12.6 5.5 14.6 10.4 14.6 14.4C14.6 19.6 11.6 23.4 8 23.4C4.4 23.4 1.4 19.6 1.4 14.4C1.4 10.4 3.4 5.5 8 5.5Z" />
            <ellipse className="festive-bulb__shine" cx="5.6" cy="12.4" rx="1.5" ry="3" />
          </svg>
        </span>
      ))}
    </div>
  );
}

/**
 * A string of festive bulbs hanging from a scalloped wire along the top edge of the nearest
 * positioned parent. Bulbs glow softly and twinkle out of step (steady with reduced motion).
 */
export function StringLights({ count = 14, className }: StringLightsProps) {
  const wide = Math.max(4, Math.min(24, Math.round(count)));
  const narrow = Math.max(3, Math.ceil(wide / 2));
  return (
    <div aria-hidden="true" className={cx('festive-lights', className)}>
      <LightString count={narrow} variant="narrow" />
      <LightString count={wide} variant="wide" />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Holly sprig
// ---------------------------------------------------------------------------

export interface HollySprigProps {
  /** Rendered width in px (default 56; height is 3/4 of it). Override with CSS for fluid sizes. */
  size?: number;
  /** Mirror horizontally (for the opposite corner). */
  flip?: boolean;
  className?: string;
  style?: CSSProperties;
}

/** Holly leaf along +x from (0,0) to (26,0) with scalloped, spiky edges (local art units). */
const HOLLY_LEAF =
  'M0 0Q2.86 -1.4 5.72 -7.85Q9.36 -5.78 13 -8.75Q16.64 -4.35 20.28 -4.99Q23.14 0.03 26 0Q23.14 -0.03 20.28 4.99Q16.64 4.35 13 8.75Q9.36 5.78 5.72 7.85Q2.86 1.4 0 0Z';

/** Two glossy holly leaves and three red berries. Decorative (aria-hidden). */
export function HollySprig({ size = 56, flip = false, className, style }: HollySprigProps) {
  return (
    <svg
      viewBox="0 0 64 48"
      width={size}
      height={round(size * 0.75)}
      aria-hidden="true"
      focusable="false"
      className={cx('festive-holly', className)}
      style={style}
    >
      <g transform={flip ? 'translate(64 0) scale(-1 1)' : undefined} strokeLinejoin="round" strokeLinecap="round">
        {[
          'translate(30 27) rotate(-152) scale(1.1)',
          'translate(34 27) rotate(-28) scale(1.1)',
          'translate(32 30) rotate(95) scale(0.72)',
        ].map((t) => (
          <g key={t} transform={t}>
            <path d={HOLLY_LEAF} fill="#1f8a50" stroke="#0f4d2c" strokeWidth="1.6" />
            <path d="M1.5 0L23 0" fill="none" stroke="#0f4d2c" strokeWidth="1.2" opacity="0.7" />
            <path d="M6 -3.2Q11 -5.2 16 -3.4" fill="none" stroke="#ffffff" strokeWidth="1.3" opacity="0.35" />
          </g>
        ))}
        {[
          [27.5, 27, 4.6],
          [36.5, 27.5, 4.6],
          [32, 20.5, 4.4],
        ].map(([cx0, cy0, r]) => (
          <g key={`${cx0}-${cy0}`}>
            <circle cx={cx0} cy={cy0} r={r} fill="#d8283a" stroke="#6e1020" strokeWidth="1.5" />
            <circle cx={cx0 - 1.4} cy={cy0 - 1.5} r={1.3} fill="#ffffff" opacity="0.75" />
          </g>
        ))}
      </g>
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Twinkle — Rally's original mascot
// ---------------------------------------------------------------------------

export type TwinklePose = 'wave' | 'cheer';

export interface TwinkleProps extends Omit<SVGProps<SVGSVGElement>, 'children' | 'title'> {
  /** 'wave' (default): one point raised in a hello. 'cheer': both raised, eyes squeezed happy. */
  pose?: TwinklePose;
  /** Rendered width/height in px (default 120). For fluid sizes pass CSS, e.g. className="h-28 w-auto". */
  size?: number;
  /** Accessible name. Omit (default) to keep Twinkle decorative (aria-hidden). */
  title?: string;
  /** Idle motion (sway when waving, hop when cheering). Default true; never with reduced motion. */
  animated?: boolean;
}

// Body outlines: a chubby five-point star with soft rounded tips, centre (64,79), in a 128×128 box.
const BODY: Record<TwinklePose, string> = {
  wave:
    'M58.6 39.89Q64 31 69.4 39.89L76.32 51.31Q79.87 57.16 86.7 56.76L95.97 56.23Q104.27 55.75 100.88 63.34L93.51 79.86Q90.3 87.04 89.75 94.89L88.95 106.2Q88.32 115.06 80.05 111.81L70.81 108.18Q64 105.5 57.19 108.18L47.95 111.81Q39.68 115.06 39.05 106.2L38.25 94.89Q37.7 87.04 33.14 80.63L26.3 71.03Q20.77 63.27 30.08 61.19L40.47 58.87Q48.13 57.16 52.2 50.45Z',
  cheer:
    'M59.09 39.76Q64 31 68.91 39.76L74.79 50.27Q78.43 56.78 85.89 56.89L96 57.04Q105.06 57.17 101.05 65.29L93.84 79.87Q90.3 87.04 89.57 95L88.49 106.78Q87.69 115.48 79.64 112.09L70.63 108.3Q64 105.5 57.37 108.3L48.36 112.09Q40.31 115.48 39.51 106.78L38.43 95Q37.7 87.04 34.16 79.87L26.95 65.29Q22.94 57.17 32 57.04L42.11 56.89Q49.57 56.78 53.21 50.27Z',
};

// Dark pine outline (the `ink` token), not cocoa brown.
const OUTLINE = '#14261c';
const CREAM = '#fffdf6';
const SANTA_RED = '#e3263b';

/** Four-point sparkle centred on (x, y) with radius r. */
function sparklePath(x: number, y: number, r: number): string {
  const k = r * 0.22;
  return `M${x} ${y - r}Q${x + k} ${y - k} ${x + r} ${y}Q${x + k} ${y + k} ${x} ${y + r}Q${x - k} ${y + k} ${x - r} ${y}Q${x - k} ${y - k} ${x} ${y - r}Z`;
}

const SPARKLES: Record<TwinklePose, Array<[number, number, number]>> = {
  wave: [
    [116, 44, 5.5],
    [119, 60, 3.4],
  ],
  cheer: [
    [14, 40, 6.5],
    [114, 40, 6.5],
    [9, 72, 3.6],
    [120, 74, 3.6],
  ],
};

/**
 * Twinkle: a chubby, rounded butter-yellow star with rosy cheeks, a tiny happy face and a
 * red-and-white Santa hat. Original artwork for Rally (not based on any existing character).
 */
export function Twinkle({ pose = 'wave', size = 120, title, animated = true, className, ...rest }: TwinkleProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const bodyFill = `twinkle-body-${uid}`;
  const titleId = `twinkle-title-${uid}`;
  const cheer = pose === 'cheer';
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 128 128"
      width={size}
      height={size}
      role={title ? 'img' : undefined}
      aria-labelledby={title ? titleId : undefined}
      aria-hidden={title ? undefined : true}
      focusable="false"
      className={cx('festive-twinkle', `festive-twinkle--${pose}`, animated && 'festive-twinkle--animated', className)}
      {...rest}
    >
      {title ? <title id={titleId}>{title}</title> : null}
      <defs>
        <radialGradient id={bodyFill} cx="0.4" cy="0.36" r="0.68">
          <stop offset="0" stopColor="#fff6c2" />
          <stop offset="0.45" stopColor="#ffd94d" />
          <stop offset="1" stopColor="#f4b414" />
        </radialGradient>
      </defs>

      {/* Sparkles */}
      <g fill="#ffd23f" stroke={OUTLINE} strokeWidth="1.6" strokeLinejoin="round">
        {SPARKLES[pose].map(([x, y, r]) => (
          <path key={`${x}-${y}`} d={sparklePath(x, y, r)} />
        ))}
      </g>

      {/* Soft ground shadow */}
      <ellipse cx="64" cy="119" rx="30" ry="4.5" fill={OUTLINE} opacity="0.18" />

      {/* Body */}
      <path d={BODY[pose]} fill={`url(#${bodyFill})`} stroke={OUTLINE} strokeWidth="3.2" strokeLinejoin="round" />
      {/* Clay highlights: a soft gloss top-left plus a tiny glint near the top point */}
      <ellipse cx="46" cy="64" rx="7.5" ry="4" transform="rotate(-32 46 64)" fill="#ffffff" opacity="0.6" />
      <circle cx="58.5" cy="52" r="2" fill="#ffffff" opacity="0.6" />

      {/* Cheeks */}
      <ellipse cx="45.5" cy="87" rx="6.2" ry="3.8" fill="#ff8fa3" opacity="0.85" />
      <ellipse cx="82.5" cy="87" rx="6.2" ry="3.8" fill="#ff8fa3" opacity="0.85" />

      {/* Face */}
      {cheer ? (
        <g fill="none" stroke={OUTLINE} strokeWidth="3" strokeLinecap="round">
          <path d="M48.5 80Q54 73.5 59.5 80" />
          <path d="M68.5 80Q74 73.5 79.5 80" />
        </g>
      ) : (
        <g>
          <ellipse cx="54" cy="78" rx="4" ry="5.2" fill={OUTLINE} />
          <ellipse cx="74" cy="78" rx="4" ry="5.2" fill={OUTLINE} />
          <circle cx="55.5" cy="76" r="1.6" fill="#ffffff" />
          <circle cx="75.5" cy="76" r="1.6" fill="#ffffff" />
        </g>
      )}
      {cheer ? (
        <g>
          <path d="M56.5 86Q64 86.6 71.5 86Q70.6 96 64 96Q57.4 96 56.5 86Z" fill={OUTLINE} stroke={OUTLINE} strokeWidth="1.5" strokeLinejoin="round" />
          <path d="M59.6 92.4Q64 89 68.4 92.4Q67 95.4 64 95.4Q61 95.4 59.6 92.4Z" fill="#ff7a8a" />
        </g>
      ) : (
        <path d="M58.5 86.5Q64 92.5 69.5 86.5" fill="none" stroke={OUTLINE} strokeWidth="2.8" strokeLinecap="round" />
      )}

      {/* Santa hat, tipped to one side on the top point */}
      <g transform="rotate(12 64 40)" stroke={OUTLINE} strokeWidth="3" strokeLinejoin="round">
        <path d="M51.5 38.5C52 27 57.5 17.5 67.5 14C75 11.5 83 13.5 87.5 20C82.5 19.5 78.5 22 77.5 27L77.5 38.5Z" fill={SANTA_RED} />
        <path d="M56.5 34C57 28 60 22.5 65 19.5" fill="none" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round" opacity="0.4" />
        <rect x="49" y="35" width="30" height="10.5" rx="5.25" fill={CREAM} />
        <circle cx="88.5" cy="21.5" r="5.5" fill={CREAM} />
      </g>
    </svg>
  );
}
