/**
 * SantaHost — Rally's Santa Claus: a funny cartoon Santa by default, or the host's own photo
 * dressed up as Santa ("Santa mode") on the projector. Part of the 'christmas' theme only: the
 * home page, JoinBanner, Podium and the host's "Santa mode" button render Santa only when
 * useTheme().theme is 'christmas' (this component itself does not check the theme).
 *
 *   <SantaHost mood="lobby" size={160} bubble="left" />                                  // cartoon Santa
 *   <SantaHost photo={santa.dataUrl} adjust={santa.adjust} mood="lobby" size={160} />    // host as Santa
 *
 * Cartoon SVG overlays on a round face: a big floppy red Santa hat with a white fur brim, a sprig
 * of holly and a pom-pom, a huge fluffy beard and curly moustache, rosy cheeks, a shiny red nose
 * and, optionally, tiny round spectacles.
 *
 *  - No photo (or an invalid one) and `fallback="cartoon"` (default): a drawn, original Santa
 *    face — fluffy white hair, peach cheeks, bushy white brows, a cheeky WINK in the lobby, a
 *    squeezed-shut belly LAUGH on the podium, and a big toothy grin. Decorative (aria-hidden).
 *  - A valid data: URL photo: the photo, in a gold ring, replaces the drawn face, with a little gap
 *    in the beard so the real smile peeks through. Tuned for a centred head-and-shoulders
 *    headshot; `adjust` (zoom 1–2, offsetY -30…30 % of the size) moves only the PHOTO underneath,
 *    so the host can line their face up with the beard and hat. The photo is a real
 *    <img alt="Your host as Santa">.
 *  - `fallback="none"`: renders nothing without a valid photo.
 *
 * A speech bubble cycles kind, silly Christmas one-liners every 6 s (first line only, and no
 * motion, with prefers-reduced-motion). The bubble is decorative (aria-hidden). Gentle bob +
 * pom-pom swing + sparkles only under `motion-safe:`.
 *
 * Privacy: photos come from this browser's localStorage (lib/santaPhoto.ts); only data: URLs are
 * rendered, so the <img> can never make a network request. Anything else gets the cartoon face.
 */
import { useEffect, useId, useState, type CSSProperties } from 'react';
import { DEFAULT_SANTA_ADJUST, isSantaDataUrl, normalizeSantaAdjust, type SantaAdjust } from '../lib/santaPhoto.ts';
import { cx } from '../ui/cx.ts';
import { useReducedMotion } from '../ui/useReducedMotion.ts';

export type SantaMood = 'lobby' | 'podium';
/** Where the speech bubble sits relative to Santa ('none' hides it). */
export type SantaBubbleSide = 'left' | 'right' | 'top' | 'none';
/** What SantaHost shows without a valid photo: Rally's drawn cartoon Santa, or nothing. */
export type SantaFallback = 'cartoon' | 'none';

export interface SantaHostProps {
  /** The host's photo as a data: URL (useSantaPhoto()?.dataUrl). Omit for the cartoon Santa. */
  photo?: string | null;
  /** Photo transform (zoom 1–2, offsetY -30…30 % of the size, glasses). Missing fields use defaults. */
  adjust?: Partial<SantaAdjust> | null;
  /** Which jokes Santa tells (and, for the cartoon, the face): 'lobby' (default, a wink) or 'podium' (a big laugh). */
  mood?: SantaMood;
  /** Without a valid photo: 'cartoon' (default) draws Rally's cartoon Santa; 'none' renders nothing. */
  fallback?: SantaFallback;
  /**
   * Avatar size (the square that holds hat, face and beard). A number is px (width and height);
   * a string is any CSS height, used as-is in an inline style, e.g. 'clamp(7rem, 3rem + 6vw, 10rem)'
   * (CSS math needs spaces around + and -) or '100%' of a definite-height parent (width follows, 1:1).
   * Default 160.
   */
  size?: number | string;
  /** Alt text for the photo. Default "Your host as Santa". (The cartoon face is decorative.) */
  alt?: string;
  /** Tiny round spectacles. Defaults to `adjust.glasses`. */
  glasses?: boolean;
  /** Speech bubble position. Default 'right'. */
  bubble?: SantaBubbleSide;
  /** Bubble text size / width classes (defaults suit a projector). */
  bubbleClassName?: string;
  /** Idle motion (bob, pom-pom swing, line changes). Default true; never with reduced motion. */
  animated?: boolean;
  className?: string;
}

/**
 * Silly but kind one-liners: Santa teases himself and the game, never the players (no jokes about
 * anyone's looks, nobody is "naughty", and no reindeer names, which players often use as
 * nicknames). The first line is the reduced-motion line.
 */
export const SANTA_LINES: Readonly<Record<SantaMood, readonly string[]>> = {
  lobby: [
    'Ho ho ho! Phones out, elves!',
    "Join now or it's coal in your stocking.",
    'Scan the code. The reindeer are double-parked!',
    'This beard is 100% real. Mostly.',
    "I'm checking the leaderboard twice.",
    "Fun fact: I've never lost a quiz. Never played one.",
    "No peeking at your neighbour's answers. Santa knows.",
    'Pick a funny nickname. Santa reads them all.',
  ],
  podium: [
    'Ho ho ho! Santa approves!',
    'Nice list: confirmed.',
    'Everyone else: still on the nice list. Probably.',
    'Extra cookies for the winners!',
    "I'd hug you all, but the beard sheds.",
    'The elves demand a rematch.',
    'Same time next year? Ho ho ho!',
  ],
};

/** How long each speech bubble line stays up. */
export const SANTA_LINE_MS = 6000;

// Local artwork palette (Christmas red / evergreen / gold on snow white; cool shading, no cocoa).
const LINE = '#221a1d';
const RED = '#e3263b';
const RED_DARK = '#b3122a';
const FUR = '#ffffff';
const FUR_SHADE = '#d6e2ee';
const CURL = '#aebfd1';
const GOLD = '#ffc83d';
const GREEN = '#1f9d55';
const GREEN_DARK = '#0f5e31';
// Cartoon face only.
const SKIN_LIGHT = '#ffe3c8';
const SKIN = '#ffc9a0';
const SKIN_SHADE = '#f3a57d';
const MOUTH = '#7d1530';
const TONGUE = '#ff6f86';

/** The beard's opening for the mouth: a small gap for a real smile, a big one for the cartoon's laugh. */
const GRIN_GAP = {
  photo: 'M84 132Q100 125 116 132Q100 144 84 132Z',
  cartoon: 'M80 132Q100 125 120 132Q100 156 80 132Z',
} as const;

/** Four-point sparkle centred on (x, y), radius r. */
function sparkle(x: number, y: number, r: number): string {
  const k = r * 0.24;
  return `M${x} ${y - r}Q${x + k} ${y - k} ${x + r} ${y}Q${x + k} ${y + k} ${x} ${y + r}Q${x - k} ${y + k} ${x - r} ${y}Q${x - k} ${y - k} ${x} ${y - r}Z`;
}

/** Cycle through `lines` every SANTA_LINE_MS (static first line with reduced motion / animated=false). */
function useSpeechLine(lines: readonly string[], cycle: boolean): { line: string; index: number } {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    setIndex(0);
    if (!cycle || lines.length < 2) return;
    const id = window.setInterval(() => setIndex((i) => (i + 1) % lines.length), SANTA_LINE_MS);
    return () => window.clearInterval(id);
  }, [lines, cycle]);
  const i = cycle ? index % lines.length : 0;
  return { line: lines[i] ?? '', index: i };
}

export function SantaHost({
  photo,
  adjust,
  mood = 'lobby',
  fallback = 'cartoon',
  size = 160,
  alt = 'Your host as Santa',
  glasses,
  bubble = 'right',
  bubbleClassName,
  animated = true,
  className,
}: SantaHostProps) {
  const reduced = useReducedMotion();
  const moving = animated && !reduced;
  const valid = isSantaDataUrl(photo);
  const cartoon = !valid && fallback === 'cartoon';
  const { line, index } = useSpeechLine(SANTA_LINES[mood] ?? SANTA_LINES.lobby, (valid || cartoon) && moving && bubble !== 'none');

  if (!valid && !cartoon) return null;

  const { zoom, offsetY, glasses: storedGlasses } = normalizeSantaAdjust({ ...DEFAULT_SANTA_ADJUST, ...adjust });
  const showGlasses = glasses ?? storedGlasses;
  const avatarSize: CSSProperties = typeof size === 'number' ? { width: size, height: size } : { height: size, aspectRatio: '1 / 1' };

  const avatar = (
    <div
      data-santa-avatar=""
      data-santa-face={valid ? 'photo' : 'cartoon'}
      // The drawn Santa is decoration (like the old mascot); a host photo is a real, labelled image.
      aria-hidden={valid ? undefined : true}
      className={cx('relative shrink-0', moving && 'motion-safe:animate-bob')}
      style={avatarSize}
    >
      {valid ? (
        // The photo on a snowy backdrop, clipped to the ring's circle (centre 100,108 r 72 in the 200×200 overlay).
        <div
          className="absolute left-[14%] top-[18%] h-[72%] w-[72%] overflow-hidden rounded-full"
          style={{ background: 'radial-gradient(circle at 50% 30%, #ffffff 0%, #e4f1fb 55%, #bcd9f0 100%)' }}
        >
          <img
            src={photo}
            alt={alt}
            draggable={false}
            decoding="async"
            className="block h-full w-full select-none object-cover"
            style={{ transform: `translateY(${offsetY}%) scale(${zoom})`, transformOrigin: '50% 50%' }}
          />
        </div>
      ) : (
        <SantaCartoonFace mood={mood} />
      )}
      {/* The gold ring frames a photo; the drawn Santa has fluffy hair at the sides instead. */}
      <SantaOverlay glasses={showGlasses} moving={moving} grin={valid ? 'photo' : 'cartoon'} ring={valid} />
    </div>
  );

  if (bubble === 'none') {
    return <div className={cx('inline-flex max-w-full', className)}>{avatar}</div>;
  }

  const speech = (
    <div
      aria-hidden="true"
      data-santa-bubble=""
      className={cx(
        'relative min-w-0 rounded-[1.25rem] border-[3px] border-[#221a1d] bg-white px-[0.9em] py-[0.55em] text-center font-display font-bold leading-snug text-[#221a1d] shadow-[0_5px_0_0_rgb(34_26_29/0.25)]',
        bubbleClassName ?? 'max-w-[clamp(9rem,5rem+8vw,15rem)] text-[clamp(0.95rem,0.7rem+0.55vw,1.45rem)]',
        bubble === 'top' && 'mb-1',
      )}
    >
      <span key={`${mood}-${index}`} className={cx('block', moving && 'motion-safe:animate-pop-in')}>
        {line}
      </span>
      {/* Tail pointing at Santa: a rotated square with two outlined edges. */}
      <span
        className={cx(
          'absolute h-4 w-4 rotate-45 border-[#221a1d] bg-white',
          bubble === 'left' && '-right-[0.6rem] top-1/2 -mt-2 border-r-[3px] border-t-[3px]',
          bubble === 'right' && '-left-[0.6rem] top-1/2 -mt-2 border-b-[3px] border-l-[3px]',
          bubble === 'top' && '-bottom-[0.6rem] left-1/2 -ml-2 border-b-[3px] border-r-[3px]',
        )}
      />
    </div>
  );

  return (
    <div
      className={cx(
        'inline-flex max-w-full',
        bubble === 'top' ? 'flex-col items-center gap-3' : 'items-center gap-[clamp(0.75rem,1.2vw,1.25rem)]',
        className,
      )}
    >
      {bubble === 'right' ? (
        <>
          {avatar}
          {speech}
        </>
      ) : (
        <>
          {speech}
          {avatar}
        </>
      )}
    </div>
  );
}

/** Bushy white eyebrow over the left eye (art units); the right one is mirrored. */
const BROW = 'M64 86C63 80 68 76 73 78C76 73 84 73 87 77C91 75 97 78 96 83C88 80 74 81 64 86Z';
/**
 * Fluffy white hair on the left (the right is mirrored): tucked under the hat brim, puffing out
 * between the brim and the beard; its inner edge hides under the face.
 */
const HAIR = 'M50 72C38 68 26 72 24 80C17 84 16 95 22 100C17 107 20 116 29 117C36 118 42 114 48 110Z';

/**
 * Rally's own cartoon Santa face, drawn under the hat/beard overlay when there is no photo.
 * Lobby: a cheeky wink (one eye shut, that brow dropped, the other brow up). Podium: both eyes
 * squeezed shut in a belly laugh with laugh lines. Either way a big toothy grin shows through the
 * beard's (wider) mouth gap. Original artwork; decorative.
 */
function SantaCartoonFace({ mood }: { mood: SantaMood }) {
  const skinId = `santa-skin-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const laugh = mood === 'podium';
  const happyEye = (x: number) => `M${x - 11} 97Q${x} 85 ${x + 11} 97`;
  return (
    <svg
      viewBox="0 0 200 200"
      aria-hidden="true"
      focusable="false"
      data-santa-expression={laugh ? 'laugh' : 'wink'}
      className="pointer-events-none absolute inset-0 h-full w-full"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <defs>
        <radialGradient id={skinId} cx="0.42" cy="0.36" r="0.7">
          <stop offset="0" stopColor={SKIN_LIGHT} />
          <stop offset="0.6" stopColor={SKIN} />
          <stop offset="1" stopColor={SKIN_SHADE} />
        </radialGradient>
      </defs>

      {/* Hair puffs at the sides (under the face, brim and beard) */}
      <g fill={FUR} stroke={LINE} strokeWidth="3">
        <path d={HAIR} />
        <path d={HAIR} transform="translate(200 0) scale(-1 1)" />
      </g>

      {/* Head (the hat covers the top, the beard the sides and chin) */}
      <ellipse cx="100" cy="103" rx="56" ry="60" fill={`url(#${skinId})`} stroke={LINE} strokeWidth="3" />

      {/* Open, laughing mouth with a row of top teeth: only what sits inside the beard's mouth gap shows */}
      <path d="M78 132Q100 124 122 132Q100 162 78 132Z" fill={MOUTH} />
      <path d="M80 130Q100 124 120 130L120 137Q100 131.5 80 137Z" fill="#ffffff" />
      <ellipse cx="100" cy="145" rx="12" ry="6" fill={TONGUE} />

      {/* Eyes */}
      {laugh ? (
        <g fill="none" stroke={LINE} strokeWidth="3.8">
          <path d={happyEye(80)} />
          <path d={happyEye(120)} />
        </g>
      ) : (
        <g>
          <ellipse cx="80" cy="94" rx="6" ry="7.6" fill={LINE} />
          <circle cx="82.2" cy="91" r="2.2" fill="#ffffff" />
          <circle cx="78.2" cy="97.4" r="1" fill="#ffffff" opacity="0.8" />
          <path d={happyEye(120)} fill="none" stroke={LINE} strokeWidth="3.8" />
        </g>
      )}
      {/* Laugh lines at the outer corners of shut eyes */}
      <g fill="none" stroke={LINE} strokeWidth="2.2" opacity="0.75">
        {laugh ? <path d="M66 89L61 86.5M65.5 95L60 95.5" /> : null}
        <path d="M134 89L139 86.5M134.5 95L140 95.5" />
      </g>

      {/* Bushy brows: the winking side drops, the other shoots up; both lift for the laugh */}
      <g fill={FUR} stroke={LINE} strokeWidth="2.2">
        <path d={BROW} transform={laugh ? 'translate(0 -1) rotate(-4 80 81)' : 'translate(0 -2)'} />
        <path d={BROW} transform={laugh ? 'translate(200 -1) scale(-1 1) rotate(-4 80 81)' : 'translate(200 3) scale(-1 1) rotate(6 80 81)'} />
      </g>
    </svg>
  );
}

/** Hat, beard, moustache, cheeks, nose (+ spectacles) drawn over the photo or cartoon face. Decorative. */
function SantaOverlay({ glasses, moving, grin, ring }: { glasses: boolean; moving: boolean; grin: keyof typeof GRIN_GAP; ring: boolean }) {
  const noseId = `santa-nose-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <svg
      viewBox="0 0 200 200"
      aria-hidden="true"
      focusable="false"
      className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <defs>
        <radialGradient id={noseId} cx="0.38" cy="0.34" r="0.7">
          <stop offset="0" stopColor="#ff8a8a" />
          <stop offset="0.5" stopColor="#ef2b3c" />
          <stop offset="1" stopColor="#b10f25" />
        </radialGradient>
      </defs>

      {/* Gold ring around the photo */}
      {ring ? (
        <g fill="none">
          <circle cx="100" cy="108" r="72" stroke={LINE} strokeWidth="10" />
          <circle cx="100" cy="108" r="72" stroke={GOLD} strokeWidth="5.5" />
          <circle cx="100" cy="108" r="72" stroke="#fff3c4" strokeWidth="1.6" strokeDasharray="2 14" opacity="0.9" />
        </g>
      ) : null}

      {/* Sparkles */}
      <g fill={GOLD} stroke={LINE} strokeWidth="1.8">
        {(
          [
            [16, 46, 7],
            [186, 150, 6],
            [12, 160, 4.5],
          ] as const
        ).map(([x, y, r], i) => (
          <path
            key={`${x}-${y}`}
            d={sparkle(x, y, r)}
            className={moving ? 'motion-safe:animate-twinkle' : undefined}
            style={{ transformBox: 'fill-box', transformOrigin: 'center', animationDelay: `${i * 0.8}s` }}
          />
        ))}
      </g>

      {/* Rosy cheeks (under the moustache) */}
      <ellipse cx="68" cy="109" rx="12.5" ry="7.5" fill="#ff4f74" opacity="0.42" />
      <ellipse cx="132" cy="109" rx="12.5" ry="7.5" fill="#ff4f74" opacity="0.42" />

      {/* Huge fluffy beard, with a gap for the smile */}
      <path
        fillRule="evenodd"
        fill={FUR}
        stroke={LINE}
        strokeWidth="3"
        d={
          'M40 84C30 94 26 108 28 120Q16 132 26 146Q18 162 34 170Q34 186 52 188Q60 200 78 195Q90 204 100 197' +
          'Q110 204 122 195Q140 200 148 188Q166 186 166 170Q182 162 174 146Q184 132 172 120C174 108 170 94 160 84' +
          'C154 98 150 112 140 122Q100 132 60 122C50 112 46 98 40 84Z' +
          GRIN_GAP[grin]
        }
      />
      <g fill="none" stroke={CURL} strokeWidth="2.4">
        <path d="M40 132q5 -5 10 0" />
        <path d="M150 132q5 -5 10 0" />
        <path d="M46 154q6 -6 12 0" />
        <path d="M142 154q6 -6 12 0" />
        <path d="M66 172q6 -6 12 0" />
        <path d="M122 172q6 -6 12 0" />
        <path d="M94 184q6 -6 12 0" />
        <path d="M70 150q5 -5 10 0" />
        <path d="M120 150q5 -5 10 0" />
      </g>

      {/* Curly moustache */}
      <path
        fill={FUR}
        stroke={LINE}
        strokeWidth="3"
        d="M100 117C92 109 76 109 66 115C58 120 52 114 48 106C46 122 58 134 74 133C86 133 95 129 100 124C105 129 114 133 126 133C142 134 154 122 152 106C148 114 142 120 134 115C124 109 108 109 100 117Z"
      />
      <path d="M62 124q10 4 22 1M138 124q-10 4 -22 1" fill="none" stroke={CURL} strokeWidth="2" />

      {/* Spectacles (optional): tiny round reading glasses */}
      {glasses ? (
        <g data-santa-glasses="">
          <g fill="none" stroke={LINE} strokeWidth="5">
            <circle cx="80" cy="93" r="11" />
            <circle cx="120" cy="93" r="11" />
            <path d="M91 92Q100 86 109 92M69 91L56 86M131 91L144 86" />
          </g>
          <g fill="#ffffff" fillOpacity="0.16" stroke={GOLD} strokeWidth="2.6">
            <circle cx="80" cy="93" r="11" />
            <circle cx="120" cy="93" r="11" />
          </g>
          <path d="M91 92Q100 86 109 92M69 91L56 86M131 91L144 86" fill="none" stroke={GOLD} strokeWidth="2.4" />
          <path d="M73 88q3 -3 7 -3M113 88q3 -3 7 -3" fill="none" stroke="#ffffff" strokeWidth="2" opacity="0.9" />
        </g>
      ) : null}

      {/* Shiny red cartoon nose */}
      <circle cx="100" cy="110" r="9.5" fill={`url(#${noseId})`} stroke={LINE} strokeWidth="2.6" />
      <ellipse cx="96.6" cy="106.6" rx="3.1" ry="2.2" fill="#ffffff" opacity="0.9" transform="rotate(-25 96.6 106.6)" />
      <circle cx="104" cy="114" r="1.1" fill="#ffffff" opacity="0.5" />

      {/* Floppy hat tip + pom-pom (behind the hat body; swings gently) */}
      <g
        className={moving ? 'motion-safe:animate-wiggle' : undefined}
        style={{ transformBox: 'view-box', transformOrigin: '176px 48px', animationDuration: '3.4s' }}
      >
        <path
          fill={RED}
          stroke={LINE}
          strokeWidth="3"
          d="M166 40C178 36 186 44 188 54C192 68 194 84 190 97C184 93 180 84 176 74C172 64 166 58 158 54Z"
        />
        <path d="M184 60C187 70 188 80 187 88" fill="none" stroke={RED_DARK} strokeWidth="3" opacity="0.7" />
        <circle cx="189" cy="103" r="10.5" fill={FUR} stroke={LINE} strokeWidth="3" />
        <path d="M184 100q3 -3 7 -1M186 107q3 2 6 0" fill="none" stroke={FUR_SHADE} strokeWidth="2" />
      </g>

      {/* Hat body */}
      <path fill={RED} stroke={LINE} strokeWidth="3" d="M38 70C34 38 58 12 100 9C138 6 166 20 180 46C176 58 166 62 162 70Z" />
      <path d="M150 22C164 30 174 40 178 48" fill="none" stroke={RED_DARK} strokeWidth="4" opacity="0.55" />
      <path d="M52 56C52 40 64 26 84 19" fill="none" stroke="#ffffff" strokeWidth="4.5" opacity="0.4" />

      {/* White fur brim across the forehead */}
      <path fill={FUR} stroke={LINE} strokeWidth="3" d="M30 64Q100 33 170 64A11 11 0 0 1 168 85Q100 58 32 85A11 11 0 0 1 30 64Z" />
      <g fill="none" stroke={FUR_SHADE} strokeWidth="2.4">
        <path d="M40 73q4 -3 8 0" />
        <path d="M76 58q4 -3 8 0" />
        <path d="M100 55q4 -3 8 0" />
        <path d="M124 58q4 -3 8 0" />
        <path d="M150 67q4 -3 8 0" />
        <path d="M60 73q4 -3 8 0M134 71q4 -3 8 0" />
      </g>

      {/* Holly on the brim */}
      <g stroke={GREEN_DARK} strokeWidth="1.8">
        <path fill={GREEN} d="M58 60Q50 48 38 50Q42 54 40 58Q46 58 46 63Q52 60 58 60Z" />
        <path fill={GREEN} d="M58 60Q66 46 78 48Q74 52 76 56Q70 56 70 61Q64 58 58 60Z" />
      </g>
      <g fill={RED} stroke={LINE} strokeWidth="1.6">
        <circle cx="54" cy="61" r="3.8" />
        <circle cx="62" cy="61" r="3.8" />
        <circle cx="58" cy="55" r="3.8" />
      </g>
      <g fill="#ffffff" opacity="0.8">
        <circle cx="52.8" cy="59.8" r="1.1" />
        <circle cx="60.8" cy="59.8" r="1.1" />
        <circle cx="56.8" cy="53.8" r="1.1" />
      </g>
    </svg>
  );
}
