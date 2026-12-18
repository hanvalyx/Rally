/**
 * Christmas cast artwork (client/src/game-ui/cast): the chibi characters, the 'duo' and 'sleigh'
 * scenes and their motion stylesheet, rendered with react-dom/server.
 *
 *  - API: one root <svg> with a viewBox per scene (so callers can size it by height or width), the
 *    right characters / poses per slot, `only`, `size`, `title` (labelled image) vs decorative,
 *    `paused` / `animated` toggling the .cc-anim motion hook, defaults for missing slots.
 *  - Faces: a photo head is an <image> in a square box with preserveAspectRatio "meet" (uniform scale,
 *    never stretched) and no transform of its own; no photo → the drawn cartoon face.
 *  - Geometry: the hat brim sits across HEAD_IMAGE.hatLine and the collar starts just under chinLine,
 *    wide enough for long hair; seated riders have no feet.
 *  - SVG hygiene: ids unique across several instances on one page, every url(#…) resolves, animated
 *    groups never carry a transform attribute (CSS would silently override it).
 *  - cast.css: motion only under prefers-reduced-motion: no-preference and .cc-anim, keyframes touch
 *    transform/opacity only, every loop is seamless (first frame = last frame), heads never scale,
 *    every animation name exists.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_CAST, HEAD_IMAGE, type CastMemberView } from '../../shared/cast.ts';
import { HEAD_MASK } from '../../client/src/cast/headMask.ts';
import { CastCharacter, castMember, ChristmasCast } from '../../client/src/game-ui/cast/ChristmasCast.tsx';
import { COSTUME_GUIDES, PHOTO_HAT } from '../../client/src/game-ui/cast/Character.tsx';
import { CHAR_VIEW, CHIN_Y, CX, HAT_LINE_Y, HEAD_BOX, headX, headY, mirrorPath } from '../../client/src/game-ui/cast/geometry.ts';
import { DRIVER_GRIPS, RIDER_SCALE, SLEIGH_VIEW } from '../../client/src/game-ui/cast/Sleigh.tsx';

const CSS = readFileSync(fileURLToPath(new URL('../../client/src/game-ui/cast/cast.css', import.meta.url)), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const PHOTO_1 = '/media/cast/head-1.png';
const PHOTO_2 = '/media/cast/head-2.png';
const photoCast: CastMemberView[] = [
  { slot: 1, name: 'Ana', costume: 'santa', headUrl: PHOTO_1 },
  { slot: 2, name: 'Ben', costume: 'elf', headUrl: PHOTO_2 },
];
const cartoonCast: CastMemberView[] = [...DEFAULT_CAST];

const html = (el: ReactElement) => renderToStaticMarkup(el);

/** Opening tag of the root element. */
const rootTag = (s: string) => s.slice(0, s.indexOf('>') + 1);
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;
const attrOf = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];

/** Every opening tag whose class list contains `cls`. */
function tagsWithClass(s: string, cls: string): string[] {
  return (s.match(/<[a-zA-Z][^>]*>/g) ?? []).filter((t) => (attrOf(t, 'class') ?? '').split(/\s+/).includes(cls));
}

/** Top-level `{ … }` blocks of a CSS string with their preludes. */
function cssBlocks(src: string): Array<{ prelude: string; body: string }> {
  const out: Array<{ prelude: string; body: string }> = [];
  let depth = 0;
  let start = 0;
  let pre = 0;
  for (let i = 0; i < src.length; i++) {
    if (src[i] === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (src[i] === '}') {
      depth--;
      if (depth === 0) {
        out.push({ prelude: src.slice(pre, start).trim(), body: src.slice(start + 1, i) });
        pre = i + 1;
      }
    }
  }
  return out;
}

const layer = cssBlocks(CSS).find((b) => b.prelude.startsWith('@layer'))!.body;
const layerBlocks = cssBlocks(layer);
const motion = layerBlocks.find((b) => b.prelude.includes('prefers-reduced-motion: no-preference'))!;
const keyframes = layerBlocks
  .filter((b) => b.prelude.startsWith('@keyframes'))
  .map((b) => ({ name: b.prelude.split(/\s+/)[1], frames: cssBlocks(b.body) }));

/** The class names the stylesheet animates (last compound of each selector in the motion block). */
const animatedClasses = [
  ...new Set(
    cssBlocks(motion.body)
      .filter((r) => /(^|;)\s*animation:/.test(r.body))
      .flatMap((r) => r.prelude.split(','))
      .map((sel) => sel.trim().split(/\s+/).pop()!.split('.').filter(Boolean).pop()!),
  ),
];

describe('ChristmasCast scenes', () => {
  it("'duo' is one decorative, animated SVG with both characters: slot 1 carries a present, slot 2 waves", () => {
    const s = html(<ChristmasCast cast={photoCast} scene="duo" />);
    const root = rootTag(s);
    expect(root.startsWith('<svg')).toBe(true);
    expect(attrOf(root, 'viewBox')).toMatch(/^0 0 \d+ 280$/);
    expect(attrOf(root, 'aria-hidden')).toBe('true');
    expect(attrOf(root, 'role')).toBeUndefined();
    expect(attrOf(root, 'class')!.split(' ')).toEqual(expect.arrayContaining(['cc-svg', 'cc-anim', 'cc-scene-duo']));
    expect(attrOf(root, 'height')).toBe('160');
    expect(s).toContain('data-cast-slot="1" data-cast-costume="santa" data-cast-pose="carry"');
    expect(s).toContain('data-cast-slot="2" data-cast-costume="elf" data-cast-pose="wave"');
    expect(count(s, /<svg/g)).toBe(3); // root + one nested viewport per character
  });

  it("'duo' with `only` renders just that character, in the same pose", () => {
    for (const slot of [1, 2] as const) {
      const s = html(<ChristmasCast cast={photoCast} scene="duo" only={slot} size={240} />);
      expect(attrOf(rootTag(s), 'viewBox')).toBe(`0 0 ${CHAR_VIEW.w} ${CHAR_VIEW.h}`);
      expect(attrOf(rootTag(s), 'height')).toBe('240');
      expect(attrOf(rootTag(s), 'width')).toBe(String(Math.round((240 * CHAR_VIEW.w) / CHAR_VIEW.h)));
      expect(count(s, /data-cast-slot="/g)).toBe(1);
      expect(s).toContain(`data-cast-slot="${slot}"`);
      expect(s).toContain(slot === 1 ? 'data-cast-pose="carry"' : 'data-cast-pose="wave"');
    }
  });

  it("'sleigh' seats both riders (the driver holds the reins) behind a reindeer; size is the band height", () => {
    const s = html(<ChristmasCast cast={photoCast} scene="sleigh" />);
    const root = rootTag(s);
    expect(attrOf(root, 'viewBox')).toBe(`0 0 ${SLEIGH_VIEW.w} ${SLEIGH_VIEW.h}`);
    expect(attrOf(root, 'height')).toBe('180');
    expect(attrOf(root, 'width')).toBe(String(Math.round((180 * SLEIGH_VIEW.w) / SLEIGH_VIEW.h)));
    expect(s).toContain('data-cast-slot="1" data-cast-costume="santa" data-cast-pose="ride"');
    expect(s).toContain('data-cast-slot="2" data-cast-costume="elf" data-cast-pose="drive"');
    for (const cls of ['cc-sleigh', 'cc-deer', 'cc-deer-lf', 'cc-deer-lb', 'cc-load-a', 'cc-spark', 'cc-puff']) expect(tagsWithClass(s, cls).length).toBeGreaterThan(0);
    // Seated: no feet and no ground shadow
    expect(tagsWithClass(s, 'cc-foot-a')).toHaveLength(0);
    expect(tagsWithClass(s, 'cc-shadow')).toHaveLength(0);
    const small = html(<ChristmasCast cast={photoCast} scene="sleigh" size={100} />);
    expect(attrOf(rootTag(small), 'height')).toBe('100');
  });

  it('a title turns the artwork into a labelled image', () => {
    const s = html(<ChristmasCast cast={photoCast} scene="sleigh" title="Both characters riding a sleigh" />);
    const root = rootTag(s);
    expect(attrOf(root, 'role')).toBe('img');
    expect(attrOf(root, 'aria-hidden')).toBeUndefined();
    const id = attrOf(root, 'aria-labelledby')!;
    expect(s).toContain(`<title id="${id}">Both characters riding a sleigh</title>`);
  });

  it('paused / animated={false} drop the motion hook (the still pose shows); className is passed through', () => {
    expect(attrOf(rootTag(html(<ChristmasCast cast={photoCast} scene="duo" paused className="h-full w-auto" />)), 'class')).toBe('cc-svg h-full w-auto cc-scene-duo');
    expect(attrOf(rootTag(html(<ChristmasCast cast={photoCast} scene="sleigh" paused />)), 'class')).toBe('cc-svg');
    expect(attrOf(rootTag(html(<CastCharacter member={photoCast[0]} animated={false} />)), 'class')).toBe('cc-svg');
    expect(attrOf(rootTag(html(<CastCharacter member={photoCast[0]} className="mx-auto" />)), 'class')).toBe('cc-svg cc-anim mx-auto');
  });

  it('missing or empty cast entries fall back to the default cartoon characters', () => {
    const s = html(<ChristmasCast cast={[]} scene="duo" />);
    expect(count(s, /data-cast-face="cartoon"/g)).toBe(2);
    expect(s).toContain('data-cast-slot="1" data-cast-costume="santa"');
    expect(s).toContain('data-cast-slot="2" data-cast-costume="elf"');
    expect(castMember([photoCast[1]], 1)).toEqual(DEFAULT_CAST[0]);
    expect(castMember(photoCast, 2)).toBe(photoCast[1]);
    expect(castMember(null, 2)).toEqual(DEFAULT_CAST[1]);
  });
});

describe('CastCharacter (editor preview)', () => {
  it('renders one character in the requested pose, size = height', () => {
    const s = html(<CastCharacter member={photoCast[1]} pose="idle" size={230} />);
    const root = rootTag(s);
    expect(attrOf(root, 'viewBox')).toBe(`0 0 ${CHAR_VIEW.w} ${CHAR_VIEW.h}`);
    expect(attrOf(root, 'height')).toBe('230');
    expect(attrOf(root, 'aria-hidden')).toBe('true');
    expect(s).toContain('data-cast-pose="idle"');
    // the outer side follows the slot: slot 2 waves (and flops its hat) to the right, slot 1 to the left
    expect(html(<CastCharacter member={photoCast[1]} pose="wave" />)).toContain('cc-side-r');
    expect(html(<CastCharacter member={photoCast[0]} pose="wave" />)).toContain('cc-side-l');
    expect(html(<CastCharacter member={photoCast[0]} pose="carry" />)).toContain('cc-gift-carry');
  });

  it('a photo head is a square <image> with uniform scaling (never stretched) and no transform of its own', () => {
    const s = html(<CastCharacter member={photoCast[0]} />);
    const images = (s.match(/<image [^>]*>/g) ?? []).filter((t) => attrOf(t, 'href') === PHOTO_1);
    expect(images.length).toBeGreaterThanOrEqual(1);
    for (const img of images) {
      expect(attrOf(img, 'preserveAspectRatio')).toBe('xMidYMid meet');
      expect(attrOf(img, 'width')).toBe(String(HEAD_BOX.size));
      expect(attrOf(img, 'height')).toBe(String(HEAD_BOX.size));
      expect(attrOf(img, 'x')).toBe(String(HEAD_BOX.x));
      expect(attrOf(img, 'y')).toBe(String(HEAD_BOX.y));
      expect(attrOf(img, 'transform')).toBeUndefined();
    }
    expect(s).toContain('data-cast-face="photo"');
    expect(s).not.toContain('data-cast-face="cartoon"');
  });

  it('no photo → the drawn cartoon face (different for the two slots), and no <image> at all', () => {
    const one = html(<CastCharacter member={cartoonCast[0]} />);
    const two = html(<CastCharacter member={cartoonCast[1]} />);
    for (const s of [one, two]) {
      expect(s).toContain('data-cast-face="cartoon"');
      expect(s).not.toContain('<image');
    }
    expect(one).not.toBe(two);
  });

  it('dresses the chosen costume: Santa boots + fur collar, elf curly shoes + petal collar', () => {
    const santa = html(<CastCharacter member={{ ...photoCast[0], costume: 'santa' }} />);
    const elf = html(<CastCharacter member={{ ...photoCast[0], costume: 'elf' }} />);
    expect(santa).toContain('data-cast-costume="santa"');
    expect(elf).toContain('data-cast-costume="elf"');
    expect(santa).toContain('-boot)');
    expect(elf).not.toContain('-boot)');
    expect(elf).toContain('-band)');
    expect(santa).not.toContain('-band)');
  });
});

describe('Head geometry: hat brim and collar frame the HEAD_IMAGE', () => {
  it('the head box is a square centred on the character', () => {
    expect(HEAD_BOX.x + HEAD_BOX.size / 2).toBe(CX);
    expect(HAT_LINE_Y).toBeCloseTo(HEAD_BOX.y + HEAD_IMAGE.hatLine * HEAD_BOX.size);
    expect(CHIN_Y).toBeCloseTo(HEAD_BOX.y + HEAD_IMAGE.chinLine * HEAD_BOX.size);
  });

  it('the fur brim sits across hatLine, leaves the eyes free and covers the hair width', () => {
    const { brim } = COSTUME_GUIDES;
    expect(brim.top).toBeLessThan(HAT_LINE_Y);
    expect(brim.bottom).toBeGreaterThan(HAT_LINE_Y);
    expect(brim.bottom + 3).toBeLessThan(headY(0.4)); // + fur scallop; brows/eyes sit lower (~0.45+)
    expect(brim.left).toBeLessThanOrEqual(headX(0.05));
    expect(brim.right).toBeGreaterThanOrEqual(headX(0.95));
  });

  it('the collar starts just under the chin and hides the faded neck and long hair ends', () => {
    const { collar } = COSTUME_GUIDES;
    expect(collar.top - 3).toBeGreaterThan(CHIN_Y); // the fur scallop never covers the chin
    expect(collar.top).toBeLessThan(headY(HEAD_MASK.chinFadeEnd)); // below that the head image is empty
    expect(collar.bottom).toBeGreaterThan(headY(HEAD_MASK.chinFadeEnd) + 6);
    expect(collar.left).toBeLessThanOrEqual(headX(0.1));
    expect(collar.right).toBeGreaterThanOrEqual(headX(0.9));
  });
});

describe('SVG hygiene', () => {
  const page = html(
    <div>
      <ChristmasCast cast={photoCast} scene="sleigh" title="Sleigh" />
      <ChristmasCast cast={cartoonCast} scene="duo" />
      <ChristmasCast cast={photoCast} scene="duo" only={2} />
      <CastCharacter member={photoCast[0]} pose="carry" />
      <CastCharacter member={cartoonCast[1]} pose="idle" />
    </div>,
  );

  it('ids are unique across several instances on one page, and every url(#…) reference resolves', () => {
    const ids = [...page.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThan(20);
    expect(new Set(ids).size).toBe(ids.length);
    const refs = [...page.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]);
    expect(refs.length).toBeGreaterThan(20);
    for (const r of refs) expect(ids).toContain(r);
  });

  it('animated groups never carry a transform attribute (a CSS animation would override it)', () => {
    expect(animatedClasses).toEqual(expect.arrayContaining(['cc-move', 'cc-body', 'cc-head', 'cc-tip', 'cc-arm-wave', 'cc-sleigh', 'cc-deer', 'cc-spark']));
    let checked = 0;
    for (const cls of animatedClasses) {
      for (const tag of tagsWithClass(page, cls)) {
        expect(attrOf(tag, 'transform'), `${cls} ${tag}`).toBeUndefined();
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(30);
  });

  it('every animated class name the stylesheet targets is used by the artwork', () => {
    for (const cls of animatedClasses) expect(tagsWithClass(page, cls).length, cls).toBeGreaterThan(0);
  });
});

describe('cast.css motion', () => {
  it('every animation runs only with prefers-reduced-motion: no-preference and the .cc-anim hook', () => {
    const outside = layerBlocks.filter((b) => b !== motion && !b.prelude.startsWith('@keyframes'));
    for (const b of outside) expect(b.body, b.prelude).not.toMatch(/(^|[;\s])animation(-name)?\s*:/);
    const rules = cssBlocks(motion.body).filter((r) => /animation:/.test(r.body));
    expect(rules.length).toBeGreaterThan(20);
    for (const r of rules) for (const sel of r.prelude.split(',')) expect(sel.trim(), sel).toMatch(/^\.cc-anim[ .]/);
  });

  it('keyframes only touch transform and opacity, and every loop is seamless (first frame = last frame)', () => {
    expect(keyframes.length).toBeGreaterThan(15);
    for (const { name, frames } of keyframes) {
      const props = frames.flatMap((f) => f.body.split(';').map((d) => d.split(':')[0].trim()).filter(Boolean));
      for (const p of props) expect(['transform', 'opacity', 'animation-timing-function'], `${name}: ${p}`).toContain(p);
      const at = (pct: string) => {
        const f = frames.find((x) => x.prelude.split(',').map((s) => s.trim()).includes(pct));
        return f?.body.replace(/animation-timing-function:[^;]*;?/, '').replace(/\s+/g, ' ').trim();
      };
      // One-shot "fade along a trail" loops (sparkle, puff) start and end invisible instead.
      if (name === 'cc-spark' || name === 'cc-puff') {
        expect(at('0%'), name).toMatch(/opacity: 0/);
        expect(at('100%'), name).toMatch(/opacity: 0/);
      } else {
        expect(at('0%'), name).toBeDefined();
        expect(at('100%'), name).toBe(at('0%'));
      }
    }
  });

  it('heads move with translate/rotate only (the photo is never squashed)', () => {
    const head = keyframes.filter((k) => k.name.startsWith('cc-head'));
    expect(head.length).toBeGreaterThanOrEqual(4);
    for (const k of head) for (const f of k.frames) expect(f.body, k.name).not.toMatch(/scale/);
  });

  it('every animation refers to a defined @keyframes', () => {
    const names = new Set(keyframes.map((k) => k.name));
    const used = [...motion.body.matchAll(/animation:\s*([\w-]+)/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(20);
    for (const n of used) expect(names.has(n), n).toBe(true);
  });
});

describe('Costume details and the sleigh layout', () => {
  const HAT_DOME_START = 'M52 70C48 44 72 19 110 17';
  const domeFill = (s: string) => s.match(new RegExp(`<path d="${HAT_DOME_START}[^"]*" fill="url\\(#([^)]+)\\)"`))?.[1] ?? '';

  it('Santa wears a red hat, the elf a green one (same white fur brim)', () => {
    expect(domeFill(html(<CastCharacter member={{ ...photoCast[0], costume: 'santa' }} />))).toMatch(/-red$/);
    expect(domeFill(html(<CastCharacter member={{ ...photoCast[0], costume: 'elf' }} />))).toMatch(/-green$/);
    expect(domeFill(html(<CastCharacter member={cartoonCast[1]} />))).toMatch(/-green$/);
  });

  it('over a photo the hat is drawn a little smaller (a static wrapper), still across hatLine and over the hair', () => {
    const photo = html(<CastCharacter member={photoCast[0]} />);
    const cartoon = html(<CastCharacter member={cartoonCast[0]} />);
    const wrapper = `<g transform="translate(${PHOTO_HAT.cx} ${PHOTO_HAT.cy}) scale(${PHOTO_HAT.sx} ${PHOTO_HAT.sy}) translate(${-PHOTO_HAT.cx} ${-PHOTO_HAT.cy})">`;
    expect(photo).toContain(wrapper);
    expect(cartoon).not.toContain(wrapper);
    // The wrapper isn't animated; the floppy tip inside it still is.
    const afterWrapper = photo.slice(photo.indexOf(wrapper));
    expect(afterWrapper.indexOf('class="cc-tip"')).toBeGreaterThan(0);
    const { photoBrim, brim } = COSTUME_GUIDES;
    expect(photoBrim.top).toBeLessThan(HAT_LINE_Y);
    expect(photoBrim.bottom).toBeGreaterThan(HAT_LINE_Y);
    expect(photoBrim.bottom + 3).toBeLessThan(headY(0.4));
    expect(photoBrim.left).toBeGreaterThan(brim.left);
    expect(photoBrim.right).toBeLessThan(brim.right);
    // Photo heads (hair included) are ≈ 0.55–0.62 of the box wide: the brim still covers 0.12–0.88.
    expect(photoBrim.left).toBeLessThanOrEqual(headX(0.12));
    expect(photoBrim.right).toBeGreaterThanOrEqual(headX(0.88));
  });

  it('a photo head gets an ink rim from its own alpha (behind the image); cartoon faces have their own outline', () => {
    const photo = html(<CastCharacter member={photoCast[0]} />);
    const face = photo.slice(photo.indexOf('data-cast-face="photo"'));
    const rim = face.indexOf('scale(1.06)');
    expect(rim).toBeGreaterThan(0);
    expect(rim).toBeLessThan(face.indexOf('<image'));
    expect(face).toMatch(/<rect [^>]*fill="#221a1d" mask="url\(#[^)]+-headmask\)"/);
    expect(html(<CastCharacter member={cartoonCast[0]} />)).not.toContain('-headmask');
  });

  it('the sleigh driver holds the reins with visible fists in front of the collar; both hat tips trail back', () => {
    const s = html(<ChristmasCast cast={photoCast} scene="sleigh" />);
    const driver = s.slice(s.indexOf('data-cast-pose="drive"'));
    expect(s).toMatch(/class="cc-rig cc-pose-drive cc-side-l"/);
    expect(s).toMatch(/class="cc-rig cc-pose-ride cc-side-l"/);
    // Sleeves behind the head group, fists after it (in front of the collar), both tugging together.
    const head = driver.indexOf('class="cc-head"');
    const reinGroups = [...driver.matchAll(/class="cc-arm-rein"/g)].map((m) => m.index ?? -1);
    expect(reinGroups).toHaveLength(2);
    expect(reinGroups[0]).toBeLessThan(head);
    expect(reinGroups[1]).toBeGreaterThan(head);
    // The reins start at the fists, which sit above the sleigh's rim (y ≈ 151–160 there).
    expect(DRIVER_GRIPS).toHaveLength(2);
    for (const [x, y] of DRIVER_GRIPS) {
      expect(s).toContain(`d="M${x} ${y}Q`);
      expect(y).toBeLessThan(152);
      expect(y).toBeGreaterThan(130);
    }
    expect(RIDER_SCALE).toBeGreaterThanOrEqual(0.8);
  });

  it('the sleigh is loaded: a toy sack plus four presents (one between the riders), each wobbling', () => {
    const s = html(<ChristmasCast cast={photoCast} scene="sleigh" />);
    for (const cls of ['cc-load-a', 'cc-load-b', 'cc-load-c', 'cc-load-d']) expect(tagsWithClass(s, cls), cls).toHaveLength(1);
    expect(s).toMatch(/-sack\)"/);
  });

  it('name plates on the sleigh show the riders’ names (long ones condensed to fit); no names → the gold ornament', () => {
    const named = html(<ChristmasCast cast={[{ ...photoCast[0], name: 'Santa Sam' }, { ...photoCast[1], name: 'Ivy <3' }]} scene="sleigh" />);
    expect(count(named, /data-cast-name=""/g)).toBe(2);
    expect(named).toContain('>Santa Sam</text>');
    expect(named).toContain('>Ivy &lt;3</text>');
    expect(named).not.toContain('textLength');
    const long = html(<ChristmasCast cast={[{ ...photoCast[0], name: 'Bartholomew Christmasson' }, { ...photoCast[1], name: '' }]} scene="sleigh" />);
    expect(count(long, /data-cast-name=""/g)).toBe(1);
    expect(long).toMatch(/textLength="\d+(\.\d+)?" lengthAdjust="spacingAndGlyphs"/);
    expect(html(<ChristmasCast cast={photoCast.map((m) => ({ ...m, name: '' }))} scene="sleigh" />)).not.toContain('data-cast-name');
    // The duo (join screen) shows no plates.
    expect(html(<ChristmasCast cast={[{ ...photoCast[0], name: 'Santa Sam' }, photoCast[1]]} scene="duo" />)).not.toContain('data-cast-name');
  });

  it("standing characters keep their feet on the box's floor when CSS letterboxes them", () => {
    expect(attrOf(rootTag(html(<ChristmasCast cast={photoCast} scene="duo" />)), 'preserveAspectRatio')).toBe('xMidYMax meet');
    expect(attrOf(rootTag(html(<ChristmasCast cast={photoCast} scene="duo" only={2} />)), 'preserveAspectRatio')).toBe('xMidYMax meet');
  });

  it('snow puffs stay bright while small and are gone before they grow (no grey smudges)', () => {
    const puff = keyframes.find((k) => k.name === 'cc-puff')!;
    const at = (pct: string) => puff.frames.find((f) => f.prelude.split(',').map((x) => x.trim()).includes(pct))?.body ?? '';
    expect(at('12%')).toMatch(/opacity: 1/);
    expect(Number(at('70%').match(/opacity: ([\d.]+)/)?.[1])).toBeLessThanOrEqual(0.15);
  });
});

describe('mirrorPath', () => {
  it('mirrors absolute paths around the centre line (twice = identity), flipping arc sweeps', () => {
    const d = 'M10 20L30 40C50 60 70 80 90 100Q110 120 130 140H150V160A5 6 30 0 1 170 180Z';
    const once = mirrorPath(d);
    expect(once.startsWith(`M${2 * CX - 10} 20L${2 * CX - 30} 40`)).toBe(true);
    expect(once).toContain(`A5 6 -30 0 0 ${2 * CX - 170} 180`);
    expect(mirrorPath(once)).toBe(mirrorPath(mirrorPath(mirrorPath(once))));
    expect(mirrorPath(once).replace(/-0(?=\D)/g, '0')).toBe('M10 20L30 40C50 60 70 80 90 100Q110 120 130 140H150V160A5 6 30 0 1 170 180Z');
  });

  it('rejects relative commands', () => {
    expect(() => mirrorPath('M0 0l10 10')).toThrow(/relative/);
  });
});
