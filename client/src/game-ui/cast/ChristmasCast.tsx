/**
 * ChristmasCast — the host's two chibi Christmas characters (Christmas theme only; callers decide
 * when to render it). Each character wears the face from the host's photo (CastMemberView.headUrl,
 * a cut-out head PNG following HEAD_IMAGE in shared/cast.ts) or, without a photo, one of Rally's
 * drawn cartoon faces, under a slouchy Santa hat, in a Santa suit or an elf costume.
 *
 *   <ChristmasCast cast={view.cast} scene="sleigh" className="h-full w-auto" />          // lobby
 *   <ChristmasCast cast={lookup.cast} scene="duo" className="h-full w-auto max-w-full" /> // join
 *   <ChristmasCast cast={lookup.cast} scene="duo" only={2} />                            // one of them
 *   <CastCharacter member={member} pose="wave" size={230} />                             // editor preview
 *
 * Scenes (the root is always one <svg> with a viewBox, so CSS can size it by height or width):
 *  - 'sleigh': both ride a red sleigh full of presents behind a cartoon reindeer; size = height in px
 *    (default 180; width follows, ≈ 2.5 × height). It moves in place (bob, gallop, waving, wobbling
 *    presents, sparkle trail); sliding it across the screen is up to the caller. A member's `name`,
 *    when set, is painted on a little name plate on the sleigh's side under that rider.
 *  - 'duo': standing side by side — slot 1 hops along carrying a big present, slot 2 sways and waves
 *    with a little gift dangling from the other mitten. `only` renders just that character (same pose),
 *    e.g. one on each side of a form. size = character height in px (default 160).
 *
 * Decorative by default (aria-hidden); pass `title` to make it a labelled image. Motion lives in
 * ./cast.css: transform/opacity keyframes only, every loop seamless, the characters out of phase, and
 * only under prefers-reduced-motion: no-preference. `paused` (or reduced motion) shows the still pose,
 * which is drawn as a nice pose on its own. Head images are only ever scaled uniformly.
 */
import { useId } from 'react';
import { DEFAULT_CAST, type CastMemberView, type CastSlot } from '../../../../shared/cast.ts';
import { cx } from '../../ui/cx.ts';
import { CharacterRig, CharacterSvg, type RigPose, type Side } from './Character.tsx';
import { CHAR_VIEW, safeId } from './geometry.ts';
import { Sparkle } from './parts.tsx';
import { SLEIGH_VIEW, SleighScene } from './Sleigh.tsx';
import './cast.css';

export interface ChristmasCastProps {
  /** The host's cast (both slots; a missing slot falls back to DEFAULT_CAST's cartoon character). */
  cast: CastMemberView[];
  scene: 'sleigh' | 'duo';
  /** 'duo' only: render just this character. */
  only?: CastSlot;
  /** Height in px: the sleigh band's height (default 180) or one character's height (default 160). */
  size?: number;
  /** Freeze in the still pose. */
  paused?: boolean;
  /** Accessible name; omit to keep the artwork decorative (aria-hidden). */
  title?: string;
  className?: string;
}

/** Each slot's pose in the 'duo' scene and its outer side (waving arm / hat tip point away from the middle). */
const DUO: Record<CastSlot, { pose: RigPose; side: Side; delay: number }> = {
  1: { pose: 'carry', side: 'l', delay: 0 },
  2: { pose: 'wave', side: 'r', delay: -0.45 },
};

/** The duo's viewBox: two character boxes overlapping a little (slot 2 starts at DUO_OFFSET). */
const DUO_OFFSET = 176;
const DUO_VIEW = { w: DUO_OFFSET + CHAR_VIEW.w, h: CHAR_VIEW.h } as const;

/** A cast member for `slot`, falling back to the default cartoon one. */
export function castMember(cast: readonly CastMemberView[] | null | undefined, slot: CastSlot): CastMemberView {
  return cast?.find((m) => m?.slot === slot) ?? DEFAULT_CAST.find((m) => m.slot === slot) ?? DEFAULT_CAST[0];
}

function a11y(title: string | undefined, titleId: string) {
  return title ? { role: 'img' as const, 'aria-labelledby': titleId } : { 'aria-hidden': true as const };
}

export function ChristmasCast({ cast, scene, only, size, paused = false, title, className }: ChristmasCastProps) {
  const uid = `cc${safeId(useId())}`;
  const titleId = `${uid}-title`;
  const one = castMember(cast, 1);
  const two = castMember(cast, 2);
  const classes = cx('cc-svg', !paused && 'cc-anim', className);

  if (scene === 'sleigh') {
    const h = size ?? 180;
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox={`0 0 ${SLEIGH_VIEW.w} ${SLEIGH_VIEW.h}`}
        width={Math.round((h * SLEIGH_VIEW.w) / SLEIGH_VIEW.h)}
        height={h}
        focusable="false"
        className={classes}
        data-cast-scene="sleigh"
        {...a11y(title, titleId)}
      >
        {title ? <title id={titleId}>{title}</title> : null}
        <SleighScene rider={one} driver={two} uid={uid} />
      </svg>
    );
  }

  const h = size ?? 160;
  const slots: CastSlot[] = only === 1 || only === 2 ? [only] : [1, 2];
  const w = slots.length === 1 ? CHAR_VIEW.w : DUO_VIEW.w;
  return (
    // Standing characters: if CSS letterboxes the box (e.g. max-w-full in a narrow column), keep
    // their feet on the box's floor instead of floating in its middle.
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${w} ${CHAR_VIEW.h}`}
      preserveAspectRatio="xMidYMax meet"
      width={Math.round((h * w) / CHAR_VIEW.h)}
      height={h}
      focusable="false"
      className={cx(classes, 'cc-scene-duo')}
      data-cast-scene="duo"
      {...a11y(title, titleId)}
    >
      {title ? <title id={titleId}>{title}</title> : null}
      {slots.length === 2 ? (
        // A few sparkles around the pair
        <g>
          {(
            [
              [DUO_VIEW.w / 2 + 2, 30, 7],
              [14, 70, 5],
              [DUO_VIEW.w - 12, 96, 5.5],
            ] as const
          ).map(([x, y, r], i) => (
            <g key={`${x}-${y}`} transform={`translate(${x} ${y})`}>
              <Sparkle r={r} className={`cc-spark cc-spark-${i + 2}`} />
            </g>
          ))}
        </g>
      ) : null}
      {slots.map((slot, i) => {
        const spec = DUO[slot];
        return (
          <CharacterSvg
            key={slot}
            member={slot === 1 ? one : two}
            pose={spec.pose}
            side={spec.side}
            uid={`${uid}-s${slot}`}
            x={slots.length === 2 && i === 1 ? DUO_OFFSET : 0}
            y={0}
            width={CHAR_VIEW.w}
            height={CHAR_VIEW.h}
            delay={spec.delay}
          />
        );
      })}
    </svg>
  );
}

export interface CastCharacterProps {
  member: CastMemberView;
  pose?: 'wave' | 'ride' | 'carry' | 'idle';
  /** Character height in px (default 160; width is 11/14 of it). */
  size?: number;
  /** Idle motion (default true; never with reduced motion). */
  animated?: boolean;
  className?: string;
}

/** One character on its own (e.g. the cast editor's live preview). Decorative (aria-hidden). */
export function CastCharacter({ member, pose = 'wave', size = 160, animated = true, className }: CastCharacterProps) {
  const uid = `cc${safeId(useId())}`;
  const side: Side = member.slot === 2 ? 'r' : 'l';
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${CHAR_VIEW.w} ${CHAR_VIEW.h}`}
      width={Math.round((size * CHAR_VIEW.w) / CHAR_VIEW.h)}
      height={size}
      focusable="false"
      aria-hidden="true"
      className={cx('cc-svg', animated && 'cc-anim', className)}
      data-cast-scene="character"
    >
      <CharacterRig member={member} pose={pose} side={side} uid={uid} />
    </svg>
  );
}
