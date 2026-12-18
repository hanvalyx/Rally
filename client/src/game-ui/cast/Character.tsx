/**
 * One chibi Christmas cast character (see ./ChristmasCast.tsx for the public components): an
 * oversized head — the host's cut-out photo head, or a drawn cartoon face — under a slouchy Santa hat,
 * on a small round body in a Santa suit or an elf tunic, with mittens, boots or curly shoes.
 *
 * Head image placement follows HEAD_IMAGE (shared/cast.ts): the square head PNG fills HEAD_BOX, the
 * fur brim of the hat sits across hatLine (0.30) and the collar starts just under chinLine (0.90), so
 * the photo's soft cut edges (hair top, neck) are always tucked under hat and collar. The photo is
 * only ever scaled uniformly (preserveAspectRatio meet) and gently rotated with the head; it gets a thin
 * ink rim from its own alpha, and the hat is drawn a little smaller over it (PHOTO_HAT) so it sits on
 * the narrower photo head instead of floating past the temples. Santa wears a red hat, the elf a green one.
 *
 * Every moving part is its own <g> with a stable class name, animated by ./cast.css:
 *   cc-rig (pose + side classes) > cc-shadow, cc-move > cc-body > cc-foot-a/b, cc-gift, cc-arm-wave,
 *   cc-arm-rein · cc-move > cc-head > cc-tip · cc-move > cc-arm-rein (the driver's fists, in front of
 *   the collar). Animated groups never carry a transform attribute (a CSS animation would override
 *   it); static placement uses wrapper groups instead.
 */
import { useState, type CSSProperties, type ReactNode } from 'react';
import type { CastCostume, CastMemberView } from '../../../../shared/cast.ts';
import {
  CHAR_VIEW,
  CX,
  HEAD_BOX,
  INK,
  PAL,
  fluffyPath,
  mirrorPath,
  puffPath,
  rnd,
  type Pt,
} from './geometry.ts';
import { FurCurls, Gift, GIFT_COLOURS } from './parts.tsx';

/** Internal poses: the public four plus 'drive' (both mittens on the reins, the sleigh's driver). */
export type RigPose = 'wave' | 'ride' | 'carry' | 'idle' | 'drive';
/** The character's "outer" side: the waving arm and the hat's floppy tip go this way. */
export type Side = 'l' | 'r';

const LINE_W = 3.2;

// ---------------------------------------------------------------------------
// Paths (drawn for the right side; mirrored around x = CX for the left)
// ---------------------------------------------------------------------------

const BODY = 'M84 165C72 175 66 192 66 210C66 232 84 245 110 245C136 245 154 232 154 210C154 192 148 175 136 165Z';
const SANTA_HEM = 'M63 219C68 238 86 251 110 251C134 251 152 238 157 219C150 231 132 238 110 238C88 238 70 231 63 219Z';

/** Hat body: a soft dome sitting on the brim, leaning toward the floppy tip. */
const HAT_DOME = 'M52 70C48 44 72 19 110 17C146 15 168 36 170 62L170 70Z';
/** The floppy tip (behind the dome): flops over the outer side and hangs down beside the brim. */
const HAT_TIP = 'M104 19C140 7 176 16 190 40C196 51 198 62 197 72L185 73C183 61 178 51 169 45C157 37 140 35 124 36Z';
const HAT_TIP_FOLD = 'M146 17C164 23 178 34 187 52';
const HAT_POM = { x: 191, y: 79, r: 12 } as const;
const HAT_SHINE = 'M66 54C66 41 79 29 98 23';

/** Fur brim across the forehead, centred on HEAD_IMAGE.hatLine (clockwise points; bulges between them). */
const BRIM_POINTS: Pt[] = [
  [48, 62], [62, 55.5], [80, 51.5], [96, 49.5], [110, 49], [124, 49.5], [140, 51.5], [158, 55.5], [172, 62],
  [177, 70.5], [172, 79],
  [158, 74.5], [140, 71.5], [124, 69.8], [110, 69.4], [96, 69.8], [80, 71.5], [62, 74.5], [48, 79],
  [43, 70.5],
];
const BRIM = fluffyPath(BRIM_POINTS, 2.6);
const BRIM_CURLS: Array<[number, number, number]> = [[55, 70, 3], [72, 63, 3.2], [93, 59.5, 3.2], [127, 59.5, 3.2], [148, 63, 3.2], [165, 70, 3], [110, 61, 2.6]];

/** Fluffy fur collar just under the chin (its top edge rises at the sides, like the jaw). */
const COLLAR_POINTS: Pt[] = [
  [54, 151], [67, 148.5], [82, 152.5], [96, 155.5], [110, 156.2], [124, 155.5], [138, 152.5], [153, 148.5], [166, 151],
  [171, 159], [165, 167],
  [149, 171], [131, 173.5], [110, 174.2], [89, 173.5], [71, 171], [55, 167],
  [49, 159],
];
const COLLAR = fluffyPath(COLLAR_POINTS, 3);
const COLLAR_CURLS: Array<[number, number, number]> = [[63, 162, 3], [84, 167, 3.2], [110, 168.5, 3.2], [136, 167, 3.2], [157, 162, 3]];

/**
 * Over a photo head the hat is drawn a little smaller around the brim's centre. A cut-out photo head
 * (hair included) fills ≈ 0.55–0.62 of the head box's width, the cartoon face ≈ 0.71, so the full-size
 * brim would overhang a photo by ~20 units a side and float past the temples. Scaled like this the brim
 * still sits across hatLine and still covers the hair, and the hat reads as worn. A static wrapper
 * (the floppy tip inside it keeps its own animation).
 */
export const PHOTO_HAT = { sx: 0.88, sy: 0.94, cx: CX, cy: 66 } as const;
const PHOTO_HAT_TRANSFORM = `translate(${PHOTO_HAT.cx} ${PHOTO_HAT.cy}) scale(${PHOTO_HAT.sx} ${PHOTO_HAT.sy}) translate(${-PHOTO_HAT.cx} ${-PHOTO_HAT.cy})`;

function outlineGuide(points: readonly Pt[]) {
  const ys = points.filter(([x]) => x === CX).map(([, y]) => y);
  const xs = points.map(([x]) => x);
  return { top: Math.min(...ys), bottom: Math.max(...ys), left: Math.min(...xs), right: Math.max(...xs) };
}

/**
 * Where the costume meets the head image (art units; compare with HEAD_BOX / HAT_LINE_Y / CHIN_Y):
 * the brim's top and bottom edge on the face's centre line and its width, the collar's top edge on
 * the centre line and its width. (Outline points; the fur scallops bulge ~3 units beyond them.)
 * `brim` is the cartoon face's hat; `photoBrim` the same brim over a photo head (PHOTO_HAT scaling).
 */
export const COSTUME_GUIDES = {
  brim: outlineGuide(BRIM_POINTS),
  photoBrim: outlineGuide(
    BRIM_POINTS.map(([x, y]) => [rnd(PHOTO_HAT.cx + (x - PHOTO_HAT.cx) * PHOTO_HAT.sx), rnd(PHOTO_HAT.cy + (y - PHOTO_HAT.cy) * PHOTO_HAT.sy)] as Pt),
  ),
  collar: outlineGuide(COLLAR_POINTS),
} as const;

/** Elf collar: a slim red band (white piping) with pointed petals and gold bells fanning over the tunic. */
const ELF_BAND_POINTS: Pt[] = [
  [56, 152], [69, 149.5], [84, 153.5], [97, 156], [110, 156.6], [123, 156], [136, 153.5], [151, 149.5], [164, 152],
  [168, 158.5], [162, 164],
  [146, 166], [128, 167.5], [110, 168], [92, 167.5], [74, 166], [58, 164],
  [52, 158.5],
];
const ELF_BAND = fluffyPath(ELF_BAND_POINTS, 1.2);
const ELF_PETALS: Array<{ d: string; bell: Pt; fill: string }> = (() => {
  const out: Array<{ d: string; bell: Pt; fill: string }> = [];
  const n = 7;
  for (let i = 0; i < n; i++) {
    const deg = 18 + (144 * i) / (n - 1); // fanning downward, 18°..162°
    const a = (deg * Math.PI) / 180;
    const ox = CX + Math.cos(a) * 46;
    const oy = 160 + Math.sin(a) * 6;
    const tx = CX + Math.cos(a) * 62;
    const ty = 162 + Math.sin(a) * 30;
    const nx = -Math.sin(a) * 11;
    const ny = Math.cos(a) * 11;
    const d = `M${rnd(ox - nx)} ${rnd(oy - ny)}Q${rnd((ox + tx) / 2 - nx * 0.7)} ${rnd((oy + ty) / 2 - ny * 0.7)} ${rnd(tx)} ${rnd(ty)}Q${rnd((ox + tx) / 2 + nx * 0.7)} ${rnd((oy + ty) / 2 + ny * 0.7)} ${rnd(ox + nx)} ${rnd(oy + ny)}Z`;
    out.push({ d, bell: [rnd(tx), rnd(ty + 1.5)], fill: i % 2 ? '#ffffff' : PAL.red });
  }
  return out;
})();

/** Elf hem: a red trim band with a zig-zag edge, a little gold bell on each point. */
const ELF_HEM = (() => {
  const pts: Pt[] = [];
  const n = 7;
  for (let i = 0; i < n; i++) {
    const x = 64 + (92 * i) / (n - 1);
    const t = i / (n - 1);
    pts.push([rnd(x), rnd(240 + Math.sin(t * Math.PI) * 10)]);
    if (i < n - 1) {
      const xm = 64 + (92 * (i + 0.5)) / (n - 1);
      pts.push([rnd(xm), rnd(233 + Math.sin(((i + 0.5) / (n - 1)) * Math.PI) * 9)]);
    }
  }
  const top = 'M63 216C68 233 86 240 110 240C134 240 152 233 157 216';
  const edge = [...pts].reverse().map(([x, y]) => `L${x} ${y}`).join('');
  return { d: `${top}L157.5 ${pts[pts.length - 1][1]}${edge}L62.5 ${pts[0][1]}Z`, bells: pts.filter((_, i) => i % 2 === 0) };
})();

// Feet (right foot; the left is mirrored)
const SANTA_LEG = 'M118 238L136 238L136.5 252L117.5 252Z';
const SANTA_BOOT = 'M115 250C115 245 139 245 139 250L140 257C150 257 157 260.5 157 264.5C157 268 152.5 269 146 269L119 269C114 269 113 265 114 259Z';
const SANTA_CUFF = fluffyPath([[112, 244], [126.5, 242.5], [141, 244], [142, 252], [126.5, 253.5], [111, 252]], 1.8);
const ELF_LEG = 'M120 236L134 236L134 257L120 257Z';
const ELF_STRIPES = 'M120 243H134V247H120ZM120 251H134V255H120Z';
const ELF_SHOE = 'M116 254C116 249 138 249 138 254L139 260C146 261 152 258 156 252C158 248 162 247 163 251C164 259 157 269 145 269L120 269C115 269 114 265 115 260Z';
const ELF_SHOE_BELL: Pt = [162.5, 247];

// Arms: shoulder → control → wrist (right side). Mittens are drawn at the wrist, pointing along the arm.
type ArmSpec = { s: Pt; c: Pt; h: Pt };
const ARMS = {
  down: { s: [140, 180], c: [153, 195], h: [157, 213] },
  wave: { s: [141, 182], c: [165, 175], h: [181, 147] },
  carry: { s: [141, 182], c: [163, 201], h: [151, 215] },
  hold: { s: [140, 180], c: [153, 196], h: [158, 212] },
  rest: { s: [140, 181], c: [157, 195], h: [166, 206] },
  // The sleigh driver: forearms come back up in front of the tummy, fists raised just under the collar
  // (so they show above the sleigh's rim, holding the reins).
  rein: { s: [140, 183], c: [154, 204], h: [134, 186] },
} as const satisfies Record<string, ArmSpec>;

const ARM_W = 18;
/** Centre of the mitten's hand in its own frame (origin = wrist, +y along the arm). */
const MITTEN_HAND: Pt = [0.5, 12];

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

const mx = (x: number, side: Side) => (side === 'r' ? x : 2 * CX - x);
const mp = (d: string, side: Side) => (side === 'r' ? d : mirrorPath(d));

/** Point on a quadratic Bézier. */
function qAt(a: Pt, b: Pt, c: Pt, t: number): Pt {
  const u = 1 - t;
  return [u * u * a[0] + 2 * u * t * b[0] + t * t * c[0], u * u * a[1] + 2 * u * t * b[1] + t * t * c[1]];
}

/** Sub-curve [t0, t1] of a quadratic Bézier (as M…Q… path data). */
function subQuad(a: Pt, b: Pt, c: Pt, t0: number, t1: number): string {
  const p0 = qAt(a, b, c, t0);
  const p2 = qAt(a, b, c, t1);
  // Control point: intersection of the tangents, via the derivative at t0 scaled to the span.
  const d0: Pt = [2 * (1 - t0) * (b[0] - a[0]) + 2 * t0 * (c[0] - b[0]), 2 * (1 - t0) * (b[1] - a[1]) + 2 * t0 * (c[1] - b[1])];
  const k = (t1 - t0) / 2;
  const p1: Pt = [p0[0] + d0[0] * k, p0[1] + d0[1] * k];
  return `M${rnd(p0[0])} ${rnd(p0[1])}Q${rnd(p1[0])} ${rnd(p1[1])} ${rnd(p2[0])} ${rnd(p2[1])}`;
}

interface CostumeColours {
  sleeve: string;
  sleeveShade: string;
  mitten: string;
  mittenLight: string;
  mittenDark: string;
}

function costumeColours(costume: CastCostume): CostumeColours {
  return costume === 'elf'
    ? { sleeve: PAL.green, sleeveShade: PAL.greenDark, mitten: PAL.red, mittenLight: PAL.redLight, mittenDark: PAL.redDark }
    : { sleeve: PAL.red, sleeveShade: PAL.redDark, mitten: PAL.green, mittenLight: PAL.greenLight, mittenDark: PAL.greenDark };
}

/** Wrist position, mitten angle (degrees) and mirror flag of an arm on `side`. */
function armFrame(spec: ArmSpec, side: Side) {
  const s: Pt = [mx(spec.s[0], side), spec.s[1]];
  const c: Pt = [mx(spec.c[0], side), spec.c[1]];
  const h: Pt = [mx(spec.h[0], side), spec.h[1]];
  const ang = (Math.atan2(h[1] - c[1], h[0] - c[0]) * 180) / Math.PI - 90;
  return { s, c, h, ang, flip: side === 'l' };
}

/**
 * Where the sleigh driver's fists are (character art units, still pose): the centre of each mitten
 * of the 'drive' pose, for scenes that attach reins to them.
 */
export function reinGrips(): { l: Pt; r: Pt } {
  const grip = (side: Side): Pt => {
    const { h, ang, flip } = armFrame(ARMS.rein, side);
    const a = (ang * Math.PI) / 180;
    const lx = flip ? -MITTEN_HAND[0] : MITTEN_HAND[0];
    const ly = MITTEN_HAND[1];
    return [rnd(h[0] + lx * Math.cos(a) - ly * Math.sin(a)), rnd(h[1] + lx * Math.sin(a) + ly * Math.cos(a))];
  };
  return { l: grip('l'), r: grip('r') };
}

/**
 * A sleeve (a soft tube), its cuff and a mitten, from the shoulder to the wrist. `part` draws only the
 * sleeve or only the hand (cuff + mitten), so a pose can layer the hands in front of the collar.
 */
function Arm({ spec, side, costume, uid, part = 'all' }: { spec: ArmSpec; side: Side; costume: CastCostume; uid: string; part?: 'all' | 'sleeve' | 'hand' }) {
  const { s, c, h, ang, flip: mirrored } = armFrame(spec, side);
  const col = costumeColours(costume);
  const d = `M${s[0]} ${s[1]}Q${c[0]} ${c[1]} ${h[0]} ${h[1]}`;
  const flip = mirrored ? ' scale(-1 1)' : '';
  const elf = costume === 'elf';
  return (
    <g>
      {part === 'hand' ? null : (
        <>
          <path d={d} fill="none" stroke={INK} strokeWidth={ARM_W + LINE_W * 2} strokeLinecap="round" />
          <path d={d} fill="none" stroke={col.sleeve} strokeWidth={ARM_W} strokeLinecap="round" />
          <path d={subQuad(s, c, h, 0.3, 0.8)} fill="none" stroke={col.sleeveShade} strokeWidth="5" strokeLinecap="round" opacity="0.35" transform={`translate(${side === 'r' ? 3.5 : -3.5} 3)`} />
          <path d={subQuad(s, c, h, 0.32, 0.72)} fill="none" stroke="#ffffff" strokeWidth="3.4" strokeLinecap="round" opacity="0.3" transform={`translate(${side === 'r' ? -3.5 : 3.5} -2.5)`} />
        </>
      )}
      {part === 'sleeve' ? null : (
        <g transform={`translate(${rnd(h[0])} ${rnd(h[1])}) rotate(${rnd(ang)})${flip}`}>
          {/* Mitten: a single outline around thumb + hand (outline pass, then fill pass) */}
          <g fill={INK} stroke={INK} strokeWidth={LINE_W * 2} strokeLinejoin="round">
            <ellipse cx="-8.6" cy="9" rx="4.6" ry="5.8" transform="rotate(28 -8.6 9)" />
            <ellipse cx={MITTEN_HAND[0]} cy={MITTEN_HAND[1]} rx="10" ry="11" />
          </g>
          <g fill={`url(#${uid}-mitten)`}>
            <ellipse cx="-8.6" cy="9" rx="4.6" ry="5.8" transform="rotate(28 -8.6 9)" />
            <ellipse cx={MITTEN_HAND[0]} cy={MITTEN_HAND[1]} rx="10" ry="11" />
          </g>
          <path d="M-5.5 8Q-3 12 -4.5 16" fill="none" stroke={col.mittenDark} strokeWidth="1.8" strokeLinecap="round" opacity="0.6" />
          <ellipse cx="3.6" cy="8.2" rx="3.2" ry="2.2" fill="#ffffff" opacity="0.45" />
          {/* Cuff */}
          {elf ? (
            <rect x="-12.5" y="-5" width="25" height="9" rx="4.5" fill={PAL.red} stroke={INK} strokeWidth={LINE_W * 0.85} />
          ) : (
            <path d={fluffyPath([[-12, -4.5], [0, -6], [12, -4.5], [13, 3.5], [0, 5], [-13, 3.5]], 1.8)} fill={`url(#${uid}-fur)`} stroke={INK} strokeWidth={LINE_W * 0.85} strokeLinejoin="round" />
          )}
          {elf ? <circle cx="0" cy="-0.5" r="2" fill={PAL.gold} stroke={INK} strokeWidth="1.2" /> : null}
        </g>
      )}
    </g>
  );
}

/** Feet + legs: Santa's black boots with fur cuffs, or the elf's striped legs and curly-toed shoes. */
function Foot({ side, costume, uid }: { side: Side; costume: CastCostume; uid: string }) {
  if (costume === 'elf') {
    const bell = [mx(ELF_SHOE_BELL[0], side), ELF_SHOE_BELL[1]];
    return (
      <g strokeLinejoin="round">
        <path d={mp(ELF_LEG, side)} fill="#ffffff" />
        <path d={mp(ELF_STRIPES, side)} fill={PAL.red} />
        <path d={mp(ELF_LEG, side)} fill="none" stroke={INK} strokeWidth={LINE_W} />
        <path d={mp(ELF_SHOE, side)} fill={`url(#${uid}-green)`} stroke={INK} strokeWidth={LINE_W} />
        <path d={mp('M120 258Q127 255.5 134 258', side)} fill="none" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" opacity="0.45" />
        <circle cx={bell[0]} cy={bell[1]} r="3.8" fill={PAL.gold} stroke={INK} strokeWidth="1.8" />
      </g>
    );
  }
  return (
    <g strokeLinejoin="round">
      <path d={mp(SANTA_LEG, side)} fill={PAL.red} stroke={INK} strokeWidth={LINE_W} />
      <path d={mp(SANTA_BOOT, side)} fill={`url(#${uid}-boot)`} stroke={INK} strokeWidth={LINE_W} />
      <path d={mp('M120 256Q127 254 134 256', side)} fill="none" stroke="#ffffff" strokeWidth="2.2" strokeLinecap="round" opacity="0.3" />
      <path d={mp(SANTA_CUFF, side)} fill={`url(#${uid}-fur)`} stroke={INK} strokeWidth={LINE_W * 0.9} />
    </g>
  );
}

/** The suit or tunic, with its trims (belt and gold buckle on both). */
function Torso({ costume, uid }: { costume: CastCostume; uid: string }) {
  const elf = costume === 'elf';
  return (
    <g strokeLinejoin="round">
      <path d={BODY} fill={`url(#${uid}-${elf ? 'green' : 'red'})`} stroke={INK} strokeWidth={LINE_W} />
      <g clipPath={`url(#${uid}-body)`}>
        {elf ? null : (
          <g>
            <rect x="102" y="164" width="16" height="90" fill={`url(#${uid}-fur)`} stroke={INK} strokeWidth="2.4" />
            <FurCurls curls={[[110, 184, 2.6], [110, 196, 2.6], [110, 228, 2.6]]} width={1.8} />
          </g>
        )}
        <rect x="56" y="204" width="108" height="13" fill={PAL.boot} stroke={INK} strokeWidth="2.4" />
        <path d="M70 207.5H150" stroke={PAL.bootLight} strokeWidth="1.6" opacity="0.8" />
        {/* soft clay shading at the lower right, gloss at the upper left */}
        <ellipse cx="144" cy="222" rx="18" ry="28" fill={elf ? PAL.greenDark : PAL.redDark} opacity="0.22" />
      </g>
      <ellipse cx="84" cy="186" rx="6" ry="10" transform="rotate(28 84 186)" fill="#ffffff" opacity="0.32" />
      {/* Buckle */}
      <rect x="99" y="200.5" width="22" height="20" rx="4.5" fill={`url(#${uid}-gold)`} stroke={INK} strokeWidth="2.6" />
      <rect x="105" y="206" width="10" height="9" rx="2" fill={PAL.boot} />
      <path d="M101.5 204.5Q104 202.8 107 202.8" fill="none" stroke="#ffffff" strokeWidth="1.6" strokeLinecap="round" opacity="0.8" />
      {/* Hem */}
      {elf ? (
        <g>
          <path d={ELF_HEM.d} fill={PAL.red} stroke={INK} strokeWidth={LINE_W} />
          <path d="M69 227C80 234 94 237 110 237C126 237 140 234 151 227" fill="none" stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" opacity="0.4" />
          <g fill={PAL.gold} stroke={INK} strokeWidth="1.6">
            {ELF_HEM.bells.map(([x, y]) => (
              <circle key={x} cx={x} cy={rnd(y + 2.4)} r="3.3" />
            ))}
          </g>
        </g>
      ) : (
        <g>
          <path d={SANTA_HEM} fill={`url(#${uid}-fur)`} stroke={INK} strokeWidth={LINE_W} />
          <FurCurls curls={[[76, 238, 3], [93, 243, 3.2], [110, 244.5, 3.2], [127, 243, 3.2], [144, 238, 3]]} />
        </g>
      )}
    </g>
  );
}

/**
 * The hat: floppy tip (own animated group) behind the dome, fur brim in front. Santa's is red; the
 * elf's is green (same shape, white fur brim and pom-pom), so the pair reads as Santa + elf even when
 * only their heads show above the sleigh.
 */
function Hat({ side, costume, uid }: { side: Side; costume: CastCostume; uid: string }) {
  const pom = { x: mx(HAT_POM.x, side), y: HAT_POM.y };
  const elf = costume === 'elf';
  const cloth = `url(#${uid}-${elf ? 'green' : 'red'})`;
  const shade = elf ? PAL.greenDark : PAL.redDark;
  return (
    <g strokeLinejoin="round" strokeLinecap="round">
      <g className="cc-tip">
        <path d={mp(HAT_TIP, side)} fill={cloth} stroke={INK} strokeWidth={LINE_W} />
        <path d={mp(HAT_TIP_FOLD, side)} fill="none" stroke={shade} strokeWidth="3" opacity="0.55" />
        <path d={puffPath(pom.x, pom.y, HAT_POM.r)} fill={`url(#${uid}-fur)`} stroke={INK} strokeWidth={LINE_W} />
        <FurCurls curls={[[pom.x - 3, pom.y + 3, 2.6], [pom.x + 4, pom.y - 2, 2.2]]} width={1.8} />
      </g>
      <path d={HAT_DOME} fill={cloth} stroke={INK} strokeWidth={LINE_W} />
      <path d={mp(HAT_SHINE, side)} fill="none" stroke="#ffffff" strokeWidth="5" opacity="0.4" />
      <path d={mp('M150 28C162 38 170 50 172 62', side)} fill="none" stroke={shade} strokeWidth="4" opacity="0.4" />
      <path d={BRIM} fill={`url(#${uid}-fur)`} stroke={INK} strokeWidth={LINE_W} />
      <FurCurls curls={BRIM_CURLS} />
      {costume === 'elf' ? (
        // A little jingle bell on the brim (the side away from the tip)
        <g transform={`translate(${mx(66, side)} 57)`}>
          <circle r="6.2" fill={`url(#${uid}-gold)`} stroke={INK} strokeWidth="2.2" />
          <path d="M-3.4 1.6H3.4" stroke={INK} strokeWidth="1.6" />
          <circle cy="3.4" r="1.2" fill={INK} />
          <circle cx="-2" cy="-2.2" r="1.4" fill="#ffffff" opacity="0.85" />
        </g>
      ) : (
        // Holly on the brim (the side away from the tip)
        <g transform={`translate(${mx(66, side)} 57)`} strokeWidth="1.6">
          <path d="M0 0Q-8 -12 -20 -10Q-16 -6 -18 -2Q-12 -2 -12 3Q-6 0 0 0Z" fill={PAL.green} stroke={PAL.greenDark} />
          <path d="M0 0Q8 -14 20 -12Q16 -8 18 -4Q12 -4 12 1Q6 -2 0 0Z" fill={PAL.green} stroke={PAL.greenDark} />
          <g fill={PAL.red} stroke={INK}>
            <circle cx="-3.8" cy="1" r="3.8" />
            <circle cx="3.8" cy="1" r="3.8" />
            <circle cx="0" cy="-5" r="3.8" />
          </g>
          <g fill="#ffffff" opacity="0.8">
            <circle cx="-5" cy="-0.2" r="1.1" />
            <circle cx="2.6" cy="-0.2" r="1.1" />
            <circle cx="-1.2" cy="-6.2" r="1.1" />
          </g>
        </g>
      )}
    </g>
  );
}

/** Collar just under the chin: hides the photo's neck fade (fur for Santa, petals + bells for the elf). */
function Collar({ costume, uid }: { costume: CastCostume; uid: string }) {
  if (costume === 'elf') {
    return (
      <g strokeLinejoin="round">
        {ELF_PETALS.map((p) => (
          <path key={p.d} d={p.d} fill={p.fill} stroke={INK} strokeWidth={LINE_W * 0.9} />
        ))}
        <g fill={`url(#${uid}-gold)`} stroke={INK} strokeWidth="1.8">
          {ELF_PETALS.map((p) => (
            <circle key={`${p.bell[0]}`} cx={p.bell[0]} cy={p.bell[1]} r="4" />
          ))}
        </g>
        <path d={ELF_BAND} fill={`url(#${uid}-band)`} stroke={INK} strokeWidth={LINE_W} />
        <path d="M60 159.5C77 164 94 165.6 110 165.6C126 165.6 143 164 160 159.5" fill="none" stroke={PAL.gold} strokeWidth="2.4" strokeLinecap="round" />
        <path d="M70 154Q90 158.5 110 159" fill="none" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" opacity="0.35" />
        <g clipPath={`url(#${uid}-collar)`}>
          <ellipse cx={CX} cy="156.5" rx="28" ry="5" fill={INK} opacity="0.22" />
        </g>
      </g>
    );
  }
  return (
    <g strokeLinejoin="round">
      <path d={COLLAR} fill={`url(#${uid}-fur)`} stroke={INK} strokeWidth={LINE_W} />
      <g clipPath={`url(#${uid}-collar)`}>
        <ellipse cx={CX} cy="157" rx="26" ry="5" fill="#9fb4ca" opacity="0.45" />
      </g>
      <FurCurls curls={COLLAR_CURLS} />
    </g>
  );
}

// ---------------------------------------------------------------------------
// Faces
// ---------------------------------------------------------------------------

/** The ink rim behind a photo head: its own silhouette (alpha), 6% larger around the face's middle. */
const PHOTO_RIM_TRANSFORM = `translate(${CX} 96) scale(1.06) translate(${-CX} -96)`;

/**
 * The host's photo head: the saved cut-out PNG in the head box (uniform scale only), with a soft
 * shadow from the hat brim on the hair/forehead (masked by the photo's own alpha, so it never darkens
 * empty space). Behind it, a thin ink rim made from the same alpha (the silhouette drawn 6% larger),
 * so the photo gets the chunky outline every other part of the character has instead of looking
 * pasted on; at the top and bottom the hat and collar cover it. Falls back to the cartoon face if the
 * image can't be loaded.
 */
function PhotoHead({ url, uid, onError }: { url: string; uid: string; onError: () => void }) {
  const { x, y, size } = HEAD_BOX;
  return (
    <g data-cast-face="photo">
      <g transform={PHOTO_RIM_TRANSFORM}>
        <rect x={x} y={y} width={size} height={size} fill={INK} mask={`url(#${uid}-headmask)`} />
      </g>
      <image href={url} x={x} y={y} width={size} height={size} preserveAspectRatio="xMidYMid meet" onError={onError} />
      <g mask={`url(#${uid}-headmask)`}>
        <rect x={x} y="70" width={size} height="30" fill={`url(#${uid}-brimshade)`} />
      </g>
    </g>
  );
}

/** The cartoon faces are drawn in this box (art units) and mapped onto HEAD_BOX (uniform scale). */
const FACE_ART = { x: 44, y: 26, size: 132 } as const;
const FACE_ART_TRANSFORM = `translate(${HEAD_BOX.x} ${HEAD_BOX.y}) scale(${Number((HEAD_BOX.size / FACE_ART.size).toFixed(4))}) translate(${-FACE_ART.x} ${-FACE_ART.y})`;

/** Rally's own cartoon faces (no photo): a cheery boy (slot 1) and a girl with long hair (slot 2). */
function CartoonFace({ variant, uid }: { variant: 1 | 2; uid: string }) {
  const hair = variant === 1 ? '#7a4526' : '#2e2230';
  const hairLight = variant === 1 ? '#a8673d' : '#54405a';
  return (
    <g data-cast-face="cartoon" strokeLinejoin="round" strokeLinecap="round" transform={FACE_ART_TRANSFORM}>
      {variant === 2 ? (
        // Long hair behind the face, hanging down to the collar
        <path d="M60 78C52 100 50 128 56 156L164 156C170 128 168 100 160 78Z" fill={hair} stroke={INK} strokeWidth={LINE_W} />
      ) : (
        <g fill={`url(#${uid}-skin)`} stroke={INK} strokeWidth={LINE_W}>
          <circle cx="63" cy="112" r="10" />
          <circle cx="157" cy="112" r="10" />
        </g>
      )}
      {variant === 1 ? (
        <path d="M60 110Q63 106 66 112M160 110Q157 106 154 112" fill="none" stroke={PAL.skinShade} strokeWidth="2.2" />
      ) : null}
      {/* Face */}
      <path d="M110 66C139 66 157 85 157 109C157 133 138 147 110 147C82 147 63 133 63 109C63 85 81 66 110 66Z" fill={`url(#${uid}-skin)`} stroke={INK} strokeWidth={LINE_W} />
      {/* Hair over the forehead */}
      {variant === 1 ? (
        <g>
          <path d="M63 100C60 82 76 70 110 70C144 70 160 82 157 100C152 94 147 92 143 96C139 87 132 85 126 91C120 83 112 83 106 91C100 83 91 85 87 93C83 87 75 89 73 97C69 93 65 95 63 100Z" fill={hair} stroke={INK} strokeWidth={LINE_W} />
          <path d="M82 80Q94 74 108 75" fill="none" stroke={hairLight} strokeWidth="3" opacity="0.8" />
        </g>
      ) : (
        <g>
          <path d="M63 104C60 84 76 70 110 70C144 70 160 84 157 104C150 98 140 94 128 95C122 89 116 88 110 92C104 88 92 89 84 96C76 96 68 99 63 104Z" fill={hair} stroke={INK} strokeWidth={LINE_W} />
          <path d="M66 98C62 112 63 126 68 138M154 98C158 112 157 126 152 138" fill="none" stroke={hair} strokeWidth="7" />
          <path d="M80 80Q94 74 106 76" fill="none" stroke={hairLight} strokeWidth="3" opacity="0.8" />
          {/* holly hair clip */}
          <g transform="translate(146 92)" strokeWidth="1.4">
            <path d="M0 0Q6 -9 15 -7Q12 -4 13 -1Q9 -1 9 3Q5 0 0 0Z" fill={PAL.green} stroke={PAL.greenDark} />
            <circle cx="0" cy="0" r="3.4" fill={PAL.red} stroke={INK} />
            <circle cx="-1" cy="-1.1" r="1" fill="#ffffff" opacity="0.8" />
          </g>
        </g>
      )}
      {/* Brows */}
      <path d="M85 99Q91 96 97 99M123 99Q129 96 135 99" fill="none" stroke={hair} strokeWidth="2.8" />
      {/* Eyes */}
      <g fill={INK}>
        <ellipse cx="92" cy="112" rx="6.6" ry="8.2" />
        <ellipse cx="128" cy="112" rx="6.6" ry="8.2" />
      </g>
      <g fill="#ffffff">
        <circle cx="94.6" cy="108.6" r="2.5" />
        <circle cx="130.6" cy="108.6" r="2.5" />
        <circle cx="90.2" cy="115.4" r="1.1" opacity="0.85" />
        <circle cx="126.2" cy="115.4" r="1.1" opacity="0.85" />
      </g>
      {variant === 2 ? <path d="M85 107L81.5 104.5M135 107L138.5 104.5" fill="none" stroke={INK} strokeWidth="2" /> : null}
      {/* Cheeks, nose, smile */}
      <ellipse cx="79" cy="126" rx="8" ry="5" fill={PAL.cheek} opacity="0.5" />
      <ellipse cx="141" cy="126" rx="8" ry="5" fill={PAL.cheek} opacity="0.5" />
      <path d="M107 121Q110 123.6 113 121" fill="none" stroke={PAL.skinShade} strokeWidth="2.2" />
      <path d="M99 128Q110 129.4 121 128Q119.4 140.5 110 140.5Q100.6 140.5 99 128Z" fill={PAL.mouth} stroke={INK} strokeWidth="2" />
      <path d="M100.2 129Q110 130.3 119.8 129L119.2 131.6Q110 132.8 100.8 131.6Z" fill="#ffffff" />
      <path d="M103.2 136.2Q110 132.4 116.8 136.2Q115 139.6 110 139.6Q105 139.6 103.2 136.2Z" fill={PAL.tongue} />
    </g>
  );
}

// ---------------------------------------------------------------------------
// The rig
// ---------------------------------------------------------------------------

/** Gradients, clip paths and the photo mask for one character (ids prefixed with `uid`). */
function RigDefs({ uid, costume, headUrl }: { uid: string; costume: CastCostume; headUrl: string | null }) {
  const cartoon = !headUrl;
  const col = costumeColours(costume);
  const { x, y, size } = HEAD_BOX;
  return (
    <defs>
      <radialGradient id={`${uid}-red`} cx="0.36" cy="0.3" r="0.8">
        <stop offset="0" stopColor={PAL.redLight} />
        <stop offset="0.5" stopColor={PAL.red} />
        <stop offset="1" stopColor={PAL.redDark} />
      </radialGradient>
      {costume === 'elf' ? (
        <radialGradient id={`${uid}-green`} cx="0.36" cy="0.3" r="0.8">
          <stop offset="0" stopColor={PAL.greenLight} />
          <stop offset="0.5" stopColor={PAL.green} />
          <stop offset="1" stopColor={PAL.greenDark} />
        </radialGradient>
      ) : null}
      <radialGradient id={`${uid}-fur`} cx="0.4" cy="0.3" r="0.85">
        <stop offset="0" stopColor="#ffffff" />
        <stop offset="0.55" stopColor="#f7fbff" />
        <stop offset="1" stopColor={PAL.furShade} />
      </radialGradient>
      <radialGradient id={`${uid}-gold`} cx="0.35" cy="0.3" r="0.8">
        <stop offset="0" stopColor={PAL.goldLight} />
        <stop offset="0.5" stopColor={PAL.gold} />
        <stop offset="1" stopColor={PAL.goldDark} />
      </radialGradient>
      {costume === 'santa' ? (
        <radialGradient id={`${uid}-boot`} cx="0.35" cy="0.25" r="0.85">
          <stop offset="0" stopColor={PAL.bootLight} />
          <stop offset="1" stopColor={PAL.boot} />
        </radialGradient>
      ) : null}
      <radialGradient id={`${uid}-mitten`} cx="0.38" cy="0.3" r="0.8">
        <stop offset="0" stopColor={col.mittenLight} />
        <stop offset="0.55" stopColor={col.mitten} />
        <stop offset="1" stopColor={col.mittenDark} />
      </radialGradient>
      {cartoon ? (
        <radialGradient id={`${uid}-skin`} cx="0.42" cy="0.36" r="0.72">
          <stop offset="0" stopColor={PAL.skinLight} />
          <stop offset="0.62" stopColor={PAL.skin} />
          <stop offset="1" stopColor={PAL.skinShade} />
        </radialGradient>
      ) : null}
      {costume === 'elf' ? (
        <linearGradient id={`${uid}-band`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#f0414f" />
          <stop offset="0.7" stopColor={PAL.red} />
          <stop offset="1" stopColor={PAL.redDark} />
        </linearGradient>
      ) : null}
      {cartoon ? null : (
        <linearGradient id={`${uid}-brimshade`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#2a0f18" stopOpacity="0.42" />
          <stop offset="0.45" stopColor="#2a0f18" stopOpacity="0.14" />
          <stop offset="1" stopColor="#2a0f18" stopOpacity="0" />
        </linearGradient>
      )}
      <clipPath id={`${uid}-body`}>
        <path d={BODY} />
      </clipPath>
      <clipPath id={`${uid}-collar`}>
        <path d={costume === 'elf' ? ELF_BAND : COLLAR} />
      </clipPath>
      {headUrl ? (
        <mask id={`${uid}-headmask`} maskUnits="userSpaceOnUse" x={x} y={y} width={size} height={size} style={{ maskType: 'alpha' }}>
          <image href={headUrl} x={x} y={y} width={size} height={size} preserveAspectRatio="xMidYMid meet" />
        </mask>
      ) : null}
    </defs>
  );
}

export interface RigProps {
  member: CastMemberView;
  pose: RigPose;
  side: Side;
  /** Unique id prefix for gradients / clip paths (from useId, sanitised). */
  uid: string;
}

/**
 * The character's drawing (a <g>, for any SVG whose user space is the CHAR_VIEW box). Use
 * <CharacterSvg> to place it.
 */
export function CharacterRig({ member, pose, side, uid }: RigProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const costume: CastCostume = member.costume === 'elf' ? 'elf' : 'santa';
  const url = member.headUrl && member.headUrl !== failedUrl ? member.headUrl : null;
  const inner: Side = side === 'r' ? 'l' : 'r';
  const seated = pose === 'ride' || pose === 'drive';
  const giftCols = costume === 'elf' ? GIFT_COLOURS.red : GIFT_COLOURS.green;

  let arms: ReactNode;
  if (pose === 'wave' || pose === 'ride') {
    const other = pose === 'ride' ? ARMS.rest : ARMS.hold;
    const hand: Pt = [mx(other.h[0], inner), other.h[1]];
    arms = (
      <>
        <g className="cc-arm-wave">
          <Arm spec={ARMS.wave} side={side} costume={costume} uid={uid} />
        </g>
        {pose === 'wave' ? (
          <g className="cc-gift cc-gift-hold">
            <path d={`M${rnd(hand[0] - 4)} ${rnd(hand[1] + 16)}Q${rnd(hand[0])} ${rnd(hand[1] + 4)} ${rnd(hand[0] + 4)} ${rnd(hand[1] + 16)}`} fill="none" stroke={INK} strokeWidth="2.4" />
            <Gift x={rnd(hand[0] - 16)} y={rnd(hand[1] + 18)} w={32} h={28} colours={costume === 'elf' ? GIFT_COLOURS.gold : GIFT_COLOURS.sky} line={2.4} />
          </g>
        ) : null}
        <Arm spec={other} side={inner} costume={costume} uid={uid} />
      </>
    );
  } else if (pose === 'carry') {
    arms = (
      <>
        <g className="cc-gift cc-gift-carry">
          <Gift x={80} y={191} w={60} h={44} colours={giftCols} line={LINE_W * 0.9} />
        </g>
        <Arm spec={ARMS.carry} side="l" costume={costume} uid={uid} />
        <Arm spec={ARMS.carry} side="r" costume={costume} uid={uid} />
      </>
    );
  } else if (pose === 'drive') {
    // Sleeves behind the collar; the fists (drawn after the head, below) in front of it.
    arms = (
      <g className="cc-arm-rein">
        <Arm spec={ARMS.rein} side="l" costume={costume} uid={uid} part="sleeve" />
        <Arm spec={ARMS.rein} side="r" costume={costume} uid={uid} part="sleeve" />
      </g>
    );
  } else {
    arms = (
      <>
        <Arm spec={ARMS.down} side="l" costume={costume} uid={uid} />
        <Arm spec={ARMS.down} side="r" costume={costume} uid={uid} />
      </>
    );
  }

  return (
    <g
      className={`cc-rig cc-pose-${pose} cc-side-${side}`}
      data-cast-slot={member.slot}
      data-cast-costume={costume}
      data-cast-pose={pose}
    >
      <RigDefs uid={uid} costume={costume} headUrl={url} />
      {seated ? null : <ellipse className="cc-shadow" cx={CX} cy="268" rx="52" ry="7" fill="#000000" fillOpacity="0.24" />}
      <g className="cc-move">
        <g className="cc-body">
          {seated ? null : (
            <>
              <g className="cc-foot-a">
                <Foot side="l" costume={costume} uid={uid} />
              </g>
              <g className="cc-foot-b">
                <Foot side="r" costume={costume} uid={uid} />
              </g>
            </>
          )}
          <Torso costume={costume} uid={uid} />
          {arms}
        </g>
        <g className="cc-head">
          {url ? <PhotoHead url={url} uid={uid} onError={() => setFailedUrl(url)} /> : <CartoonFace variant={member.slot === 2 ? 2 : 1} uid={uid} />}
          {url ? (
            <g transform={PHOTO_HAT_TRANSFORM}>
              <Hat side={side} costume={costume} uid={uid} />
            </g>
          ) : (
            <Hat side={side} costume={costume} uid={uid} />
          )}
          <Collar costume={costume} uid={uid} />
        </g>
        {pose === 'drive' ? (
          <g className="cc-arm-rein">
            <Arm spec={ARMS.rein} side="l" costume={costume} uid={uid} part="hand" />
            <Arm spec={ARMS.rein} side="r" costume={costume} uid={uid} part="hand" />
          </g>
        ) : null}
      </g>
    </g>
  );
}

export interface CharacterSvgProps extends RigProps {
  /** Placement inside a parent SVG (nested viewport), or omitted for a root SVG. */
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  /** Phase offset of every loop (seconds, usually negative), so two characters never move in lockstep. */
  delay?: number;
}

/** A character as a nested <svg> viewport (its own CHAR_VIEW user space), for scenes. */
export function CharacterSvg({ x, y, width, height, delay = 0, ...rig }: CharacterSvgProps) {
  return (
    <svg
      x={x}
      y={y}
      width={width}
      height={height}
      viewBox={`0 0 ${CHAR_VIEW.w} ${CHAR_VIEW.h}`}
      overflow="visible"
      className="cc-char"
      style={delay ? ({ '--cc-delay': `${delay}s` } as CSSProperties) : undefined}
    >
      <CharacterRig {...rig} />
    </svg>
  );
}
