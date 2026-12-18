/**
 * The lobby scene of the Christmas cast: both characters riding a red sleigh loaded with a toy sack
 * and presents, pulled by a chubby, original cartoon reindeer, with sparkles and snow puffs trailing
 * behind. The driver's fists hold the reins above the rim; both hat tips trail backwards. Riders with
 * a name get a little name plate on the sleigh's side (otherwise a gold ornament sits there).
 *
 * In-place motion only (./cast.css): the sleigh bobs, the reindeer bounds and gallops, presents
 * wobble, the back-seat rider waves and the driver tugs the reins, sparkles twinkle. Travel across the
 * screen is the caller's job (the lobby band slides this whole SVG), so it also works as a still
 * preview. Faces the right (the reindeer leads), so the caller should move it left → right.
 */
import type { CastMemberView } from '../../../../shared/cast.ts';
import { CHAR_VIEW, INK, PAL, puffPath, rnd, type Pt } from './geometry.ts';
import { CharacterSvg, reinGrips } from './Character.tsx';
import { Gift, GIFT_COLOURS, Sparkle } from './parts.tsx';

export const SLEIGH_VIEW = { w: 520, h: 210 } as const;

/**
 * Characters ride at 85% of their standing size: head boxes ≈ 58% of the scene's height, so the faces
 * stay recognisable on a projector, while the hats still clear the top of the scene.
 */
export const RIDER_SCALE = 0.85;
const RIDER_W = CHAR_VIEW.w * RIDER_SCALE;
const RIDER_H = CHAR_VIEW.h * RIDER_SCALE;
/** Top-left corners of the two riders' character boxes (scene units). */
const RIDER: Pt = [64, -5];
const DRIVER: Pt = [200, -5];

/**
 * The sleigh's red body. Its rim dips low where the riders sit (y ≈ 151–160), so their collars, fur
 * stripe / tunic and the driver's fists show above it rather than just two heads.
 */
const SLEIGH_BODY =
  'M40 118C30 120 27 140 33 156C39 172 54 181 74 181L296 181C326 181 344 163 352 141L360 121C347 137 332 148 300 152C240 158 170 159 120 155C88 152 62 140 50 120C47 116 44 116 40 118Z';
const FRONT_SCROLL = 'M351 142C356 122 364 106 378 102C392 98 398 114 388 120C380 125 373 117 380 112';
const BACK_SCROLL = 'M50 122C45 110 31 104 25 114C20 124 32 131 36 123';
const TOP_TRIM = 'M52 126C65 141 88 154 120 158C170 162 240 161 300 155C328 151 343 141 355 128';
/** Gold ornament on the side (shown when the riders have no name plates). */
const SIDE_SWIRL = 'M162 172C156 162 169 156 175 163C179 169 172 173 169 169M218 172C224 162 211 156 205 163C201 169 208 173 211 169M175 168Q190 161 205 168';
const RUNNER = 'M58 197L330 197C356 197 373 187 379 173C383 163 375 157 369 163';

/** Where the driver's fists are in the scene, still pose (the reins start there). */
export const DRIVER_GRIPS: Pt[] = (() => {
  const g = reinGrips();
  return [g.l, g.r].map(([x, y]) => [rnd(DRIVER[0] + x * RIDER_SCALE), rnd(DRIVER[1] + y * RIDER_SCALE)] as Pt);
})();
/** Reins from the driver's fists, sagging over the sleigh's front, to the reindeer's harness (under its body). */
const REINS = [
  `M${DRIVER_GRIPS[0][0]} ${DRIVER_GRIPS[0][1]}Q356 166 433 117`,
  `M${DRIVER_GRIPS[1][0]} ${DRIVER_GRIPS[1][1]}Q362 159 438 113`,
];

/** Name plates on the sleigh's side, under each rider: centre x and the widest a plate may get. */
const PLATES = [
  { cx: 158, maxW: 100 },
  { cx: 281, maxW: 76 },
] as const;
const PLATE_Y = 163;
const PLATE_H = 15;
const PLATE_FONT = 11;

const DEER = {
  fur: '#bd7743',
  furLight: '#e2a066',
  furDark: '#8a4f26',
  belly: '#f7e4c6',
  antler: '#f2d9a4',
  hoof: '#3b2a22',
} as const;

function Reindeer({ uid }: { uid: string }) {
  const leg = (d: string, colour: string, hoof: [number, number, number]) => (
    <g>
      <path d={d} fill="none" stroke={INK} strokeWidth="13.4" strokeLinecap="round" />
      <path d={d} fill="none" stroke={colour} strokeWidth="7.6" strokeLinecap="round" />
      <ellipse cx={hoof[0]} cy={hoof[1]} rx="5.6" ry="4.4" transform={`rotate(${hoof[2]} ${hoof[0]} ${hoof[1]})`} fill={DEER.hoof} stroke={INK} strokeWidth="2.4" />
    </g>
  );
  return (
    <g className="cc-deer" strokeLinejoin="round" strokeLinecap="round">
      {/* far legs (darker), then near legs, each pair swinging from hip / chest */}
      <g className="cc-deer-lb">
        {leg('M398 122Q386 136 372 141', DEER.furDark, [369, 142, 20])}
        {leg('M404 128Q394 146 380 153', DEER.fur, [377, 154, 24])}
      </g>
      <g className="cc-deer-lf">
        {leg('M444 122Q458 132 470 134', DEER.furDark, [473, 134, -10])}
        {leg('M440 128Q456 144 474 148', DEER.fur, [477, 148, -14])}
      </g>
      {/* tail */}
      <path d={puffPath(386, 104, 7.5, 7)} fill="#ffffff" stroke={INK} strokeWidth="2.6" />
      {/* body */}
      <path d="M392 112C392 96 410 88 428 89C448 90 462 100 461 116C460 132 444 140 424 139C404 138 392 128 392 112Z" fill={`url(#${uid}-deer)`} stroke={INK} strokeWidth="3" />
      <path d="M404 128C414 136 436 137 450 128C446 133 432 137 420 136C412 135 406 132 404 128Z" fill={DEER.belly} />
      <ellipse cx="412" cy="100" rx="9" ry="4.5" transform="rotate(-18 412 100)" fill="#ffffff" opacity="0.35" />
      {/* harness strap around the body with a gold buckle */}
      <path d="M426 90C430 104 431 122 427 138" fill="none" stroke={INK} strokeWidth="9" />
      <path d="M426 90C430 104 431 122 427 138" fill="none" stroke={PAL.red} strokeWidth="5" />
      <rect x="424.5" y="108" width="9" height="9" rx="2" fill={PAL.gold} stroke={INK} strokeWidth="1.8" />
      {/* neck */}
      <path d="M446 104Q456 92 464 80" fill="none" stroke={INK} strokeWidth="25" />
      <path d="M446 104Q456 92 464 80" fill="none" stroke={DEER.fur} strokeWidth="19" />
      {/* collar with jingle bells */}
      <path d="M440 98Q452 106 466 94" fill="none" stroke={INK} strokeWidth="10" />
      <path d="M440 98Q452 106 466 94" fill="none" stroke={PAL.red} strokeWidth="6" />
      <g fill={`url(#${uid}-deergold)`} stroke={INK} strokeWidth="1.6">
        <circle cx="445" cy="104.5" r="3.6" />
        <circle cx="453" cy="106" r="3.6" />
        <circle cx="461" cy="103" r="3.6" />
      </g>
      {/* antlers */}
      <g fill="none">
        <path d="M462 58C459 46 452 40 445 37M456 46C452 45 448 46 445 49M478 56C480 44 486 38 494 36M484 45C488 44 492 45 495 48" stroke={INK} strokeWidth="8" />
        <path d="M462 58C459 46 452 40 445 37M456 46C452 45 448 46 445 49M478 56C480 44 486 38 494 36M484 45C488 44 492 45 495 48" stroke={DEER.antler} strokeWidth="3.8" />
      </g>
      {/* ear */}
      <path d="M458 66C448 60 438 62 434 66C440 70 450 72 458 70Z" fill={DEER.fur} stroke={INK} strokeWidth="2.6" />
      <path d="M455 67C448 64 442 65 439 66.5C444 68.5 450 69 455 68.5Z" fill="#f3a7a0" />
      {/* head */}
      <circle cx="470" cy="74" r="21" fill={`url(#${uid}-deer)`} stroke={INK} strokeWidth="3" />
      <ellipse cx="489" cy="84" rx="14.5" ry="11" fill={DEER.belly} stroke={INK} strokeWidth="2.8" />
      <circle cx="500" cy="79.5" r="5.8" fill="#3a2420" stroke={INK} strokeWidth="2" />
      <ellipse cx="498.4" cy="77.6" rx="2" ry="1.4" fill="#ffffff" opacity="0.85" />
      <path d="M484 89Q490 93 496 89" fill="none" stroke={INK} strokeWidth="2.2" />
      <ellipse cx="474" cy="86" rx="5" ry="3.2" fill={PAL.cheek} opacity="0.55" />
      <ellipse cx="473" cy="70" rx="4.4" ry="5.6" fill={INK} />
      <circle cx="474.8" cy="67.6" r="1.8" fill="#ffffff" />
      <path d="M466 62.5Q469 60 473 61" fill="none" stroke={INK} strokeWidth="2" />
      <ellipse cx="462" cy="64" rx="5" ry="3" transform="rotate(-30 462 64)" fill="#ffffff" opacity="0.3" />
    </g>
  );
}

const SACK = {
  body: 'M14 142C0 124 2 94 22 78C29 72 33 69 34 64L50 64C51 69 55 72 62 78C82 94 84 124 70 142Z',
  ruffle: 'M33 65C24 60 23 48 31 49C30 39 40 37 42 45C46 37 56 41 53 49C61 49 61 60 52 65Z',
  tie: 'M31 61Q42 65.5 53 61L53.5 67.5Q42 72 30.5 67.5Z',
  fold: 'M60 84C68 96 70 112 66 126M24 88C18 98 16 110 18 120',
  shine: 'M26 84C20 90 16 98 15 106',
} as const;
const SACK_COLOURS = { cloth: '#b06c3c', light: '#d1925a', dark: '#7a4524' } as const;

/**
 * The load: a bulging toy sack in the back with presents stacked in front of it (kept left of the
 * back-seat rider's waving mitten), plus one more present wedged between the riders, below their
 * faces. Four presents wobble on their own loops.
 */
function Load({ uid }: { uid: string }) {
  return (
    <g>
      <g strokeLinejoin="round" strokeLinecap="round">
        <path d={SACK.body} fill={`url(#${uid}-sack)`} stroke={INK} strokeWidth="2.8" />
        <path d={SACK.fold} fill="none" stroke={SACK_COLOURS.dark} strokeWidth="2.2" opacity="0.55" />
        <path d={SACK.shine} fill="none" stroke="#ffffff" strokeWidth="3" opacity="0.3" />
        <path d={SACK.ruffle} fill={`url(#${uid}-sack)`} stroke={INK} strokeWidth="2.4" />
        <path d="M35 50Q38 45 41 49M45 48Q48 44 51 48" fill="none" stroke={SACK_COLOURS.light} strokeWidth="1.8" opacity="0.9" />
        <path d={SACK.tie} fill={PAL.gold} stroke={INK} strokeWidth="2" />
        <circle cx="42" cy="68" r="3.2" fill={PAL.gold} stroke={INK} strokeWidth="1.6" />
      </g>
      <g className="cc-load-a">
        <Gift x={4} y={104} w={42} h={38} colours={GIFT_COLOURS.red} line={2.6} />
      </g>
      <g className="cc-load-c">
        <Gift x={42} y={119} w={24} h={23} colours={GIFT_COLOURS.sky} line={2.2} />
      </g>
      <g className="cc-load-b">
        <Gift x={10} y={80} w={30} h={26} colours={GIFT_COLOURS.gold} line={2.4} />
      </g>
    </g>
  );
}

/** The present between the riders (behind them, sitting on the sleigh's floor). */
function MiddleGift() {
  return (
    <g className="cc-load-d">
      <Gift x={211} y={126} w={30} h={34} colours={GIFT_COLOURS.green} line={2.4} />
    </g>
  );
}

/** Roughly how wide `text` sets at PLATE_FONT in a rounded display face (art units). */
const textWidth = (text: string) => [...text].length * PLATE_FONT * 0.58;

/**
 * A rider's name on a little cream plate on the sleigh's side (only when the host gave one). Long
 * names are condensed to fit the plate (textLength), so a plate never runs off the sleigh.
 */
function NamePlate({ name, cx, maxW }: { name: string; cx: number; maxW: number }) {
  const natural = textWidth(name);
  const textMax = maxW - 12;
  const w = Math.min(maxW, Math.max(30, natural + 12));
  const squeeze = natural > textMax;
  return (
    <g data-cast-name="">
      <rect x={rnd(cx - w / 2)} y={PLATE_Y - PLATE_H / 2} width={rnd(w)} height={PLATE_H} rx="5.5" fill="#fff6dc" stroke={INK} strokeWidth="2" />
      <rect x={rnd(cx - w / 2 + 2.4)} y={PLATE_Y - PLATE_H / 2 + 2.4} width={rnd(w - 4.8)} height={PLATE_H - 4.8} rx="3.6" fill="none" stroke={PAL.goldDark} strokeWidth="1" opacity="0.8" />
      <text
        className="cc-name"
        x={cx}
        y={PLATE_Y + 0.5}
        textAnchor="middle"
        dominantBaseline="middle"
        fontSize={PLATE_FONT}
        fontWeight="700"
        fontFamily="Fredoka, Nunito, ui-rounded, system-ui, sans-serif"
        fill={INK}
        {...(squeeze ? { textLength: textMax, lengthAdjust: 'spacingAndGlyphs' as const } : {})}
      >
        {name}
      </text>
    </g>
  );
}

const SPARKS: Array<[number, number, number]> = [
  [24, 166, 6.5],
  [8, 144, 4.2],
  [34, 192, 4.6],
  [6, 184, 3.4],
  [42, 140, 3.6],
];
const PUFFS = [0, 1, 2];

export interface SleighSceneProps {
  rider: CastMemberView;
  driver: CastMemberView;
  uid: string;
}

/** The sleigh scene's content, for an SVG with viewBox 0 0 SLEIGH_VIEW.w SLEIGH_VIEW.h. */
export function SleighScene({ rider, driver, uid }: SleighSceneProps) {
  const names = !!(rider.name || driver.name);
  return (
    <g className="cc-scene-sleigh">
      <defs>
        <radialGradient id={`${uid}-deer`} cx="0.38" cy="0.3" r="0.8">
          <stop offset="0" stopColor={DEER.furLight} />
          <stop offset="0.55" stopColor={DEER.fur} />
          <stop offset="1" stopColor={DEER.furDark} />
        </radialGradient>
        <radialGradient id={`${uid}-deergold`} cx="0.35" cy="0.3" r="0.8">
          <stop offset="0" stopColor={PAL.goldLight} />
          <stop offset="0.5" stopColor={PAL.gold} />
          <stop offset="1" stopColor={PAL.goldDark} />
        </radialGradient>
        <clipPath id={`${uid}-seat`} clipPathUnits="userSpaceOnUse">
          <rect x="0" y="-40" width={SLEIGH_VIEW.w} height="216" />
        </clipPath>
        <linearGradient id={`${uid}-sleigh`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={PAL.redLight} />
          <stop offset="0.35" stopColor={PAL.red} />
          <stop offset="1" stopColor={PAL.redDark} />
        </linearGradient>
        <radialGradient id={`${uid}-sack`} cx="0.38" cy="0.3" r="0.8">
          <stop offset="0" stopColor={SACK_COLOURS.light} />
          <stop offset="0.55" stopColor={SACK_COLOURS.cloth} />
          <stop offset="1" stopColor={SACK_COLOURS.dark} />
        </radialGradient>
      </defs>

      {/* Sparkle trail + snow puffs kicked up by the runners (behind everything) */}
      {SPARKS.map(([x, y, r], i) => (
        <g key={`${x}-${y}`} transform={`translate(${x} ${y})`}>
          <Sparkle r={r} className={`cc-spark cc-spark-${i + 1}`} line={1.4} />
        </g>
      ))}
      {PUFFS.map((i) => (
        <g key={i} transform="translate(64 193)">
          <path className={`cc-puff cc-puff-${i + 1}`} d={puffPath(0, 0, 7, 7)} fill="#f4fbff" opacity="0.9" />
        </g>
      ))}

      <g className="cc-sleigh">
        <Load uid={uid} />
        <MiddleGift />
        {/* Riders are seated: nothing of them shows below the sleigh's floor. The driver's hat tip
            trails backwards like the back-seat rider's (side 'l'), with the speed of the ride. */}
        <g clipPath={`url(#${uid}-seat)`}>
          <CharacterSvg member={rider} pose="ride" side="l" uid={`${uid}-a`} x={RIDER[0]} y={RIDER[1]} width={rnd(RIDER_W)} height={rnd(RIDER_H)} />
          <CharacterSvg member={driver} pose="drive" side="l" uid={`${uid}-b`} x={DRIVER[0]} y={DRIVER[1]} width={rnd(RIDER_W)} height={rnd(RIDER_H)} delay={-0.4} />
        </g>

        {/* Runners and struts */}
        <g strokeLinecap="round" strokeLinejoin="round">
          <path d="M110 180V196M272 180V196" stroke={INK} strokeWidth="10" />
          <path d="M110 180V196M272 180V196" stroke={PAL.gold} strokeWidth="5" />
          <path d={RUNNER} fill="none" stroke={INK} strokeWidth="10" />
          <path d={RUNNER} fill="none" stroke={PAL.gold} strokeWidth="5" />
          <path d="M80 195.5H300" stroke="#ffffff" strokeWidth="1.6" opacity="0.6" />
        </g>
        {/* Sleigh body */}
        <g strokeLinejoin="round" strokeLinecap="round">
          <path d={BACK_SCROLL} fill="none" stroke={INK} strokeWidth="17" />
          <path d={FRONT_SCROLL} fill="none" stroke={INK} strokeWidth="17" />
          <path d={SLEIGH_BODY} fill={`url(#${uid}-sleigh)`} stroke={INK} strokeWidth="3.4" />
          <path d={BACK_SCROLL} fill="none" stroke={PAL.red} strokeWidth="10.6" />
          <path d={FRONT_SCROLL} fill="none" stroke={PAL.red} strokeWidth="10.6" />
          <path d={BACK_SCROLL} fill="none" stroke={PAL.gold} strokeWidth="2.6" />
          <path d={FRONT_SCROLL} fill="none" stroke={PAL.gold} strokeWidth="2.6" />
          <path d={TOP_TRIM} fill="none" stroke={PAL.gold} strokeWidth="4.2" />
          <path d="M60 171C64 175 70 177 78 177L294 177C312 177 326 170 336 160" fill="none" stroke={PAL.goldDark} strokeWidth="3" opacity="0.9" />
          <path d="M70 146C92 158 118 164 146 166" fill="none" stroke="#ffffff" strokeWidth="3.4" opacity="0.28" />
          {names ? (
            <>
              {rider.name ? <NamePlate name={rider.name} cx={PLATES[0].cx} maxW={PLATES[0].maxW} /> : null}
              {driver.name ? <NamePlate name={driver.name} cx={PLATES[1].cx} maxW={PLATES[1].maxW} /> : null}
            </>
          ) : (
            <>
              <path d={SIDE_SWIRL} fill="none" stroke={PAL.gold} strokeWidth="3.2" />
              <circle cx="190" cy="164.5" r="3.6" fill={PAL.gold} stroke={INK} strokeWidth="1.6" />
            </>
          )}
        </g>
        {/* Reins, from the driver's mittens to the harness */}
        <g fill="none" strokeLinecap="round">
          {REINS.map((d) => (
            <g key={d}>
              <path d={d} stroke={INK} strokeWidth="4.6" />
              <path d={d} stroke="#7a3b1c" strokeWidth="2.2" />
            </g>
          ))}
        </g>
      </g>

      <Reindeer uid={uid} />
    </g>
  );
}
