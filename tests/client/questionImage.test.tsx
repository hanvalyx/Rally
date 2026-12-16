/**
 * QuestionImage (react-dom/server render, no DOM):
 *  - with the original settings (none, or only invisible ones) the markup is byte-identical to what
 *    QuestionStage / PlayerScreens rendered before image settings existed;
 *  - framed settings render a box with object-fit / object-position / zoom styles;
 *  - the size presets keep a 4-option question on a 1080p and a 768p screen.
 */
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { ReactNode } from 'react';
import { DEFAULT_IMAGE_DISPLAY, type ImageDisplay } from '../../shared/imageDisplay.ts';
import type { PublicQuestion, RevealInfo } from '../../shared/types.ts';
import { cx } from '../../client/src/ui/cx.ts';
import {
  isOriginalFrame,
  phoneBoxHeight,
  QuestionImage,
  QuestionImageReservedSpace,
  QuestionImageViewport,
  stageBoxHeight,
  type QuestionImageContext,
} from '../../client/src/game-ui/QuestionImage.tsx';
import { QuestionStage } from '../../client/src/game-ui/QuestionStage.tsx';

const SRC = '/media/abcdefghijklmnopqrstuv.png';
const ALT = 'Saturn and its rings';
/** Server markup without the image preload hint React adds in front of the document. */
const html = (node: ReactNode) => renderToString(<>{node}</>).replace(/<link rel="preload"[^>]*\/>/g, '');

/** The prompt-image markup exactly as QuestionStage wrote it before (commit 5dbde5b). */
function originalStage(context: 'question' | 'with-option-images' | 'reveal'): string {
  const reveal = context === 'reveal';
  const hasOptionImages = context === 'with-option-images';
  return html(
    <div className="flex min-h-0 justify-center">
      <img
        src={SRC}
        alt={ALT}
        className={cx(
          'max-w-full rounded-card object-contain shadow-pop',
          reveal ? 'max-h-[clamp(5rem,14vh,12rem)]' : hasOptionImages ? 'max-h-[clamp(6rem,18vh,14rem)]' : 'max-h-[clamp(10rem,32vh,26rem)]',
        )}
      />
    </div>,
  );
}

/** The phone image exactly as PlayerScreens wrote it before. */
const ORIGINAL_PHONE = html(<img src={SRC} alt={ALT} className="max-h-28 self-center rounded-xl object-contain" />);

const FRAMED: ImageDisplay = {
  stage: { fit: 'cover', zoom: 1.5, x: 30, y: 70, size: 'large' },
  phone: { fit: 'cover', zoom: 2, x: 10, y: 20, size: 'medium', show: true },
};

/** Evaluate one of the CSS length expressions for a viewport height (1rem = 16px). */
function cssPx(expr: string, vh: number): number {
  const js = expr
    .replace(/(\d+(?:\.\d+)?)rem/g, '($1*16)')
    .replace(/(\d+(?:\.\d+)?)vh/g, `($1*${vh / 100})`)
    .replace(/(\d+(?:\.\d+)?)px/g, '$1')
    .replace(/clamp\(/g, 'C(')
    .replace(/min\(/g, 'Math.min(')
    .replace(/max\(/g, 'Math.max(')
    .replace(/calc\(/g, '(');
  return new Function('C', `return ${js};`)((lo: number, v: number, hi: number) => Math.max(lo, Math.min(v, hi))) as number;
}

function question(extra: Partial<PublicQuestion> = {}): PublicQuestion {
  return {
    id: 'q1',
    index: 0,
    total: 3,
    type: 'single',
    prompt: 'Which planet has the most moons?',
    imageUrl: SRC,
    imageAlt: ALT,
    durationSec: 20,
    points: 1000,
    scored: true,
    options: ['Saturn', 'Jupiter', 'Uranus', 'Neptune'].map((text, i) => ({ id: `o${i}`, text, imageUrl: null, imageAlt: '' })),
    imageDisplay: null,
    ...extra,
  };
}

describe('QuestionImage: original look is byte-identical', () => {
  for (const context of ['question', 'with-option-images', 'reveal'] as const) {
    it(`stage, ${context}`, () => {
      const expected = originalStage(context);
      expect(html(<QuestionImage src={SRC} alt={ALT} display={null} variant="stage" context={context} />)).toBe(expected);
      expect(html(<QuestionImage src={SRC} alt={ALT} display={undefined} variant="stage" context={context} />)).toBe(expected);
      expect(html(<QuestionImage src={SRC} alt={ALT} display={DEFAULT_IMAGE_DISPLAY} variant="stage" context={context} />)).toBe(expected);
    });
  }

  it('QuestionStage keeps the original image markup in every context', () => {
    const reveal: RevealInfo = { correctOptionIds: ['o0'], explanation: '', counts: {}, answeredCount: 0, correctCount: 0, partialCount: 0 };
    expect(html(<QuestionStage question={question()} />)).toContain(originalStage('question'));
    const pictureAnswers = question({ options: question().options.map((o) => ({ ...o, imageUrl: '/media/abcdefghijklmnopqrstuw.png' })) });
    expect(html(<QuestionStage question={pictureAnswers} />)).toContain(originalStage('with-option-images'));
    expect(html(<QuestionStage question={question()} reveal={reveal} />)).toContain(originalStage('reveal'));
    expect(html(<QuestionStage question={question()}>{'bars'}</QuestionStage>)).toContain(originalStage('reveal'));
    // A view from before the field existed (no imageDisplay at all) renders the same.
    expect(html(<QuestionStage question={question({ imageDisplay: undefined as unknown as null })} />)).toContain(originalStage('question'));
  });

  it('phone (also when the caller adds the classes it already has)', () => {
    expect(html(<QuestionImage src={SRC} alt={ALT} display={null} variant="phone" />)).toBe(ORIGINAL_PHONE);
    expect(html(<QuestionImage src={SRC} alt={ALT} display={null} variant="phone" context="question" className="self-center" />)).toBe(ORIGINAL_PHONE);
    expect(html(<QuestionImage src={SRC} alt={ALT} display={DEFAULT_IMAGE_DISPLAY} variant="phone" context="countdown" />)).toBe(ORIGINAL_PHONE);
  });

  it('settings that change nothing visible (focus point at 1× Fit) keep the original markup', () => {
    const moved: ImageDisplay = { stage: { ...DEFAULT_IMAGE_DISPLAY.stage, x: 0, y: 100 }, phone: { ...DEFAULT_IMAGE_DISPLAY.phone, x: 80 } };
    expect(html(<QuestionImage src={SRC} alt={ALT} display={moved} variant="stage" context="question" />)).toBe(originalStage('question'));
    expect(html(<QuestionImage src={SRC} alt={ALT} display={moved} variant="phone" />)).toBe(ORIGINAL_PHONE);
  });

  it('each view only changes when its own settings do', () => {
    const phoneOnly: ImageDisplay = { ...DEFAULT_IMAGE_DISPLAY, phone: FRAMED.phone };
    const stageOnly: ImageDisplay = { ...DEFAULT_IMAGE_DISPLAY, stage: FRAMED.stage };
    expect(html(<QuestionImage src={SRC} alt={ALT} display={phoneOnly} variant="stage" context="question" />)).toBe(originalStage('question'));
    expect(html(<QuestionImage src={SRC} alt={ALT} display={stageOnly} variant="phone" />)).toBe(ORIGINAL_PHONE);
    expect(isOriginalFrame('stage', phoneOnly)).toBe(true);
    expect(isOriginalFrame('phone', phoneOnly)).toBe(false);
  });

  it('countdown context (new): the original look with a bigger box', () => {
    const out = html(<QuestionImage src={SRC} alt={ALT} display={null} variant="stage" context="countdown" className="lg:flex-1" />);
    expect(out).toBe(
      html(
        <div className="flex min-h-0 justify-center lg:flex-1">
          <img src={SRC} alt={ALT} className="max-w-full rounded-card object-contain shadow-pop max-h-[clamp(10rem,38vh,30rem)]" />
        </div>,
      ),
    );
  });
});

describe('QuestionImage: framed', () => {
  it('hides the picture on phones when the author turned it off (stage unaffected)', () => {
    const hidden: ImageDisplay = { ...DEFAULT_IMAGE_DISPLAY, phone: { ...DEFAULT_IMAGE_DISPLAY.phone, show: false } };
    expect(html(<QuestionImage src={SRC} alt={ALT} display={hidden} variant="phone" />)).toBe('');
    expect(html(<QuestionImage src={SRC} alt={ALT} display={hidden} variant="stage" />)).toBe(originalStage('question'));
  });

  it('stage Fill: a 16:9 box of the size preset, picture cropped around the focus point and zoomed', () => {
    const out = html(<QuestionImage src={SRC} alt={ALT} display={FRAMED} variant="stage" context="question" />);
    const height = stageBoxHeight('large', 'question');
    expect(out).toContain('<div class="flex min-h-0 justify-center"><div data-image-frame="stage"');
    expect(out).toContain('overflow-hidden rounded-card shadow-pop');
    expect(out).toContain(`height:${height}`);
    expect(out).toContain(`width:min(100%, calc(${height} * 1.78))`);
    expect(out).toContain('object-fit:cover');
    expect(out).toContain('object-position:30% 70%');
    expect(out).toContain('transform:scale(1.5)');
    expect(out).toContain('transform-origin:30% 70%');
    expect(out).toContain(`alt="${ALT}"`);
  });

  it('stage Fit: reserves the preset height until the picture has loaded; no zoom transform at 1×', () => {
    const fit: ImageDisplay = { ...DEFAULT_IMAGE_DISPLAY, stage: { fit: 'contain', zoom: 1, x: 50, y: 50, size: 'xlarge' } };
    const out = html(<QuestionImage src={SRC} alt={ALT} display={fit} variant="stage" context="with-option-images" />);
    expect(out).toContain(`height:${stageBoxHeight('xlarge', 'with-option-images')}`);
    expect(out).toContain('object-fit:contain');
    expect(out).not.toContain('transform:');
    // The shadow waits for the picture's own shape (nothing to see before it loads).
    expect(out).not.toContain('shadow-pop');
  });

  it('phone: framed box with the phone preset, rounded like the original, caller classes kept', () => {
    const out = html(<QuestionImage src={SRC} alt={ALT} display={FRAMED} variant="phone" className="self-center max-w-full" />);
    expect(out).toContain('data-image-frame="phone"');
    expect(out).toContain('class="relative min-w-0 max-w-full self-center overflow-hidden rounded-xl"');
    expect(out).toContain(`height:${phoneBoxHeight('medium')}`);
    expect(out).toContain('object-position:10% 20%');
    expect(out).toContain('transform:scale(2)');
    expect(out).not.toContain('shadow-pop');
  });

  it('inside a preview canvas, viewport units are computed for that virtual screen', () => {
    const preview = (node: ReactNode) => html(<QuestionImageViewport value={1080}>{node}</QuestionImageViewport>);
    const original = preview(<QuestionImage src={SRC} alt={ALT} display={null} variant="stage" context="question" />);
    expect(original).toContain('max-h-[clamp(10rem,32vh,26rem)]');
    expect(original).toContain('max-height:clamp(10rem, 345.6px, 26rem)');
    const framed = preview(<QuestionImage src={SRC} alt={ALT} display={FRAMED} variant="stage" context="question" />);
    expect(framed).toContain(`height:${stageBoxHeight('large', 'question', 1080)}`);
    expect(framed).not.toMatch(/\dvh/);
    // Phones keep the original markup (rem only) in previews.
    expect(preview(<QuestionImage src={SRC} alt={ALT} display={null} variant="phone" />)).toBe(ORIGINAL_PHONE);
  });
});

describe('size presets', () => {
  const contexts: QuestionImageContext[] = ['question', 'with-option-images', 'reveal', 'countdown'];

  it('medium is the original clamp; small < medium ≤ large ≤ xlarge at every screen height', () => {
    expect(stageBoxHeight('medium', 'question')).toBe('clamp(10rem, 32vh, 26rem)');
    expect(stageBoxHeight('medium', 'with-option-images')).toBe('clamp(6rem, 18vh, 14rem)');
    expect(stageBoxHeight('medium', 'reveal')).toBe('clamp(5rem, 14vh, 12rem)');
    expect(stageBoxHeight('medium', 'countdown')).toBe('clamp(10rem, 38vh, 30rem)');
    for (const context of contexts) {
      for (const vh of [600, 720, 768, 900, 1080, 1440, 2160]) {
        const [s, m, l, xl] = (['small', 'medium', 'large', 'xlarge'] as const).map((size) => cssPx(stageBoxHeight(size, context), vh));
        expect(s, `${context}@${vh}`).toBeLessThan(m);
        expect(l, `${context}@${vh}`).toBeGreaterThanOrEqual(m);
        expect(xl, `${context}@${vh}`).toBeGreaterThanOrEqual(l);
      }
    }
  });

  it('a 4-option question still fits: on 768p the big sizes stay within the room the answers leave', () => {
    const at = (size: 'medium' | 'large' | 'xlarge', vh: number, ctx: QuestionImageContext = 'question') => cssPx(stageBoxHeight(size, ctx), vh);
    // 1080p: large ≈ 1.3× the original, extra large capped by the room left (≈ 476px).
    expect(at('large', 1080)).toBeCloseTo(at('medium', 1080) * 1.3, 0);
    expect(at('xlarge', 1080)).toBeLessThanOrEqual(1080 * 0.73 - 19.5 * 16 + 0.01);
    expect(at('xlarge', 1080)).toBeGreaterThan(at('large', 1080));
    // 768p: the original already uses nearly all the room, so bigger sizes barely grow.
    expect(at('xlarge', 768) - at('medium', 768)).toBeLessThan(5);
    expect(at('xlarge', 768, 'with-option-images') - at('medium', 768, 'with-option-images')).toBeLessThan(12);
    expect(at('xlarge', 768, 'reveal')).toBeLessThanOrEqual(768 * 0.17 + 0.01);
  });

  it("host page: Large / Extra large give back the presenter bar's height, never below Medium", () => {
    const BAR = 101; // the expanded HostControlBar at 1080p (one row + hint line)
    const at = (size: 'small' | 'medium' | 'large' | 'xlarge', vh: number, reserve: number, ctx: QuestionImageContext = 'question') =>
      cssPx(stageBoxHeight(size, ctx, null, reserve), vh);
    // No reserve = exactly the projector formula (and its string), so /display and previews are unchanged.
    for (const ctx of contexts) {
      for (const size of ['small', 'medium', 'large', 'xlarge'] as const) {
        expect(stageBoxHeight(size, ctx, null, 0)).toBe(stageBoxHeight(size, ctx));
        expect(stageBoxHeight(size, ctx, 1080, 0)).toBe(stageBoxHeight(size, ctx, 1080));
      }
      // Small / Medium never depend on the bar (the original look stays byte-identical).
      expect(stageBoxHeight('medium', ctx, null, BAR)).toBe(stageBoxHeight('medium', ctx));
      expect(stageBoxHeight('small', ctx, null, BAR)).toBe(stageBoxHeight('small', ctx));
    }
    expect(stageBoxHeight('large', 'question', null, BAR)).toBe('max(clamp(10rem, 32vh, 26rem), min(41.6vh, calc(73vh - 19.5rem - 101px), 33.8rem))');
    expect(stageBoxHeight('xlarge', 'reveal', null, BAR)).toContain('calc(17vh - 101px)');
    // 1080p host page: 4 text answers + the bar fit (the room estimate leaves 27vh + 19.5rem for the rest).
    for (const size of ['large', 'xlarge'] as const) {
      expect(at(size, 1080, BAR)).toBeLessThanOrEqual(1080 * 0.73 - 19.5 * 16 - BAR + 0.01);
      expect(at(size, 1080, BAR)).toBeGreaterThanOrEqual(at('medium', 1080, BAR));
      expect(at(size, 1080, BAR)).toBeLessThan(at(size, 1080, 0));
    }
    // A huge bar (wrapped onto several rows) or a short screen: back to Medium, never smaller.
    for (const vh of [600, 768, 1080]) {
      for (const ctx of contexts) {
        expect(at('xlarge', vh, 600, ctx), `${ctx}@${vh}`).toBeCloseTo(at('medium', vh, 0, ctx), 5);
        expect(at('large', vh, BAR, ctx), `${ctx}@${vh}`).toBeGreaterThanOrEqual(at('medium', vh, 0, ctx));
      }
    }
    // Garbage in (NaN / negative) = no reserve.
    expect(stageBoxHeight('large', 'question', null, Number.NaN)).toBe(stageBoxHeight('large', 'question'));
    expect(stageBoxHeight('large', 'question', null, -40)).toBe(stageBoxHeight('large', 'question'));
  });

  it('QuestionImageReservedSpace feeds framed stage boxes only (original look and phones untouched)', () => {
    const onHost = (node: ReactNode) => html(<QuestionImageReservedSpace value={101}>{node}</QuestionImageReservedSpace>);
    expect(onHost(<QuestionImage src={SRC} alt={ALT} display={FRAMED} variant="stage" context="question" />)).toContain(
      `height:${stageBoxHeight('large', 'question', null, 101)}`,
    );
    expect(onHost(<QuestionImage src={SRC} alt={ALT} display={null} variant="stage" context="question" />)).toBe(originalStage('question'));
    expect(onHost(<QuestionImage src={SRC} alt={ALT} display={FRAMED} variant="phone" />)).toBe(
      html(<QuestionImage src={SRC} alt={ALT} display={FRAMED} variant="phone" />),
    );
  });

  it('phone presets: small = the original 7rem; medium / large shrink on short (landscape) screens', () => {
    expect(phoneBoxHeight('small')).toBe('7rem');
    expect(cssPx(phoneBoxHeight('medium'), 800)).toBe(176);
    expect(cssPx(phoneBoxHeight('large'), 800)).toBe(256);
    expect(cssPx(phoneBoxHeight('large'), 360)).toBe(144);
  });
});
