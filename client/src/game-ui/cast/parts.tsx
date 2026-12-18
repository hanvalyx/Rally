/**
 * Small reusable pieces of the Christmas cast artwork: presents, sparkles, fur texture curls.
 * All coordinates are SVG user units of whatever box they are drawn in. Purely presentational.
 */
import { INK, PAL, rnd, sparklePath } from './geometry.ts';

export interface GiftColours {
  box: string;
  shade: string;
  ribbon: string;
}

export const GIFT_COLOURS = {
  green: { box: '#29b765', shade: '#13753c', ribbon: PAL.gold },
  red: { box: '#ec3347', shade: '#a8102a', ribbon: PAL.gold },
  gold: { box: '#ffcf4a', shade: '#d98e0b', ribbon: '#e3263b' },
  snow: { box: '#f4f8fc', shade: '#b9cadb', ribbon: '#e3263b' },
  sky: { box: '#5cc8f0', shade: '#2a86b4', ribbon: '#ffffff' },
} as const satisfies Record<string, GiftColours>;

/**
 * A wrapped present: box, lid, ribbon and a two-loop bow, with clay shading (darker right side,
 * soft highlight on the left). (x, y) is the top-left of the lid; w × h the whole present.
 */
export function Gift({ x, y, w, h, colours, line = 2.6, bow = true }: { x: number; y: number; w: number; h: number; colours: GiftColours; line?: number; bow?: boolean }) {
  const lidH = Math.max(5, h * 0.26);
  const rw = Math.max(4, w * 0.16);
  const cx = x + w / 2;
  const r = Math.min(3.5, w * 0.08);
  const bowW = Math.max(7, w * 0.26);
  const bowH = Math.max(5, w * 0.17);
  return (
    <g strokeLinejoin="round" strokeLinecap="round">
      {/* Box */}
      <rect x={rnd(x + 1.5)} y={rnd(y + lidH - 1)} width={rnd(w - 3)} height={rnd(h - lidH + 1)} rx={r} fill={colours.box} stroke={INK} strokeWidth={line} />
      <rect x={rnd(x + w * 0.68)} y={rnd(y + lidH + 0.5)} width={rnd(w * 0.3 - 2)} height={rnd(h - lidH - 2)} fill={colours.shade} opacity="0.35" />
      <rect x={rnd(cx - rw / 2)} y={rnd(y + lidH)} width={rnd(rw)} height={rnd(h - lidH - 1.2)} fill={colours.ribbon} />
      <path d={`M${rnd(cx - rw / 2)} ${rnd(y + lidH)}V${rnd(y + h - 1)}M${rnd(cx + rw / 2)} ${rnd(y + lidH)}V${rnd(y + h - 1)}`} stroke={INK} strokeWidth={line * 0.55} opacity="0.45" />
      {/* Lid */}
      <rect x={rnd(x)} y={rnd(y)} width={rnd(w)} height={rnd(lidH)} rx={r} fill={colours.box} stroke={INK} strokeWidth={line} />
      <rect x={rnd(cx - rw / 2)} y={rnd(y + line / 2)} width={rnd(rw)} height={rnd(lidH - line)} fill={colours.ribbon} />
      <path d={`M${rnd(x + 3)} ${rnd(y + lidH * 0.4)}H${rnd(x + w * 0.3)}`} stroke="#ffffff" strokeWidth={Math.max(1.2, line * 0.7)} opacity="0.55" />
      {/* Bow */}
      {bow ? (
        <g fill={colours.ribbon} stroke={INK} strokeWidth={line * 0.85}>
          <path d={`M${rnd(cx)} ${rnd(y + 0.5)}C${rnd(cx - bowW * 0.6)} ${rnd(y - bowH * 1.3)} ${rnd(cx - bowW * 1.15)} ${rnd(y - bowH * 0.2)} ${rnd(cx)} ${rnd(y + 0.5)}Z`} />
          <path d={`M${rnd(cx)} ${rnd(y + 0.5)}C${rnd(cx + bowW * 0.6)} ${rnd(y - bowH * 1.3)} ${rnd(cx + bowW * 1.15)} ${rnd(y - bowH * 0.2)} ${rnd(cx)} ${rnd(y + 0.5)}Z`} />
          <circle cx={rnd(cx)} cy={rnd(y + 0.2)} r={rnd(Math.max(2, rw * 0.42))} />
        </g>
      ) : null}
    </g>
  );
}

/** A gold four-point sparkle centred on (0, 0) (position it with a parent translate). */
export function Sparkle({ r, className, fill = PAL.gold, line = 1.6 }: { r: number; className?: string; fill?: string; line?: number }) {
  return <path className={className} d={sparklePath(0, 0, r)} fill={fill} stroke={INK} strokeWidth={line} strokeLinejoin="round" />;
}

/** Little "c" curls that give white fur its texture (drawn on top of a fur shape). */
export function FurCurls({ curls, width = 2.2, colour = PAL.curl }: { curls: ReadonlyArray<readonly [number, number, number]>; width?: number; colour?: string }) {
  const d = curls.map(([x, y, s]) => `M${rnd(x - s)} ${rnd(y)}Q${rnd(x)} ${rnd(y - s * 1.1)} ${rnd(x + s)} ${rnd(y)}`).join('');
  return <path d={d} fill="none" stroke={colour} strokeWidth={width} strokeLinecap="round" />;
}
