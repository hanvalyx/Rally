/**
 * QuestionImage — the question's picture, framed with its per-question display settings
 * (shared/imageDisplay.ts), for the big screen ('stage': host + projector) or players' phones.
 *
 *   <QuestionImage src={q.imageUrl} alt={q.imageAlt} display={q.imageDisplay} variant="stage" context="question" />
 *
 * Original look (backward compatible): when the settings for this view are the original ones
 * (no settings at all, or contain + no zoom + the original size), the ORIGINAL markup is rendered
 * byte for byte — stage: QuestionStage's centred wrapper + <img> with the context's height clamp;
 * phone: PlayerScreens' `max-h-28` <img>. Old questions therefore look exactly as before.
 *
 * Framed look (author changed something): a box whose height comes from the size preset, overflow
 * hidden and rounded like the original, holding the <img> with object-fit (Fit = contain, Fill =
 * cover), object-position x% y% and transform scale(zoom) around x% y%. Pure CSS (inline styles).
 *  - Fill: the box is a 16:9 frame (narrower when the space is), the picture fills it and crops.
 *  - Fit: the box takes the picture's own shape (read on load), so the shadow and rounded corners
 *    hug the picture like the original, and zoom crops at the picture's edges.
 *
 * Stage box heights (medium = the original clamp of each context; small ≈ 0.7×; large / xlarge
 * grow towards 1.3× / 1.6× but never past the room a 4-option question leaves on a 1080p or 768p
 * screen — minus the host's presenter bar where one is shown (QuestionImageReservedSpace) — and
 * never below medium):
 *   question            clamp(10rem, 32vh, 26rem)    (text answers)
 *   with-option-images  clamp(6rem, 18vh, 14rem)     (answers have pictures too)
 *   reveal              clamp(5rem, 14vh, 12rem)     (reveal / when QuestionStage has children)
 *   countdown           clamp(10rem, 38vh, 30rem)    (3-2-1 screen: no answers on screen yet)
 * Phone box heights: small 7rem (= the original max-h-28), medium min(11rem, 30vh), large
 * min(16rem, 40vh). Phones ignore `context`.
 *
 * Returns null for variant 'phone' when the author hid the picture on phones (display.phone.show).
 *
 * Previews: inside <QuestionImageViewport value={1080}> (the editor's scaled 1920×1080 canvas),
 * viewport-height units are computed for that virtual screen instead of the author's window, so
 * the preview shows the real size on a projector.
 */
import { createContext, useCallback, useContext, useState, type CSSProperties, type SyntheticEvent } from 'react';
import { resolveImageDisplay, type ImageDisplay, type PhoneImageFrame, type StageImageFrame } from '../../../shared/imageDisplay.ts';

export type QuestionImageContext = 'question' | 'reveal' | 'with-option-images' | 'countdown';

export interface QuestionImageProps {
  src: string;
  alt: string;
  display: ImageDisplay | null | undefined;
  variant: 'stage' | 'phone';
  context?: QuestionImageContext;
  className?: string;
}

/** Height (px) of the virtual screen a preview renders on; null = the real viewport. */
export const QuestionImageViewport = createContext<number | null>(null);

/**
 * Screen height (px) covered by UI that the room estimates below don't include: the host page's
 * sticky presenter bar (HostSessionPage measures it; 0 while the bar is collapsed). Large / Extra
 * large stage boxes give that height back so the answer tiles stay above the bar; they never shrink
 * below Medium (the original size). Default 0: projector view, editor previews.
 */
export const QuestionImageReservedSpace = createContext<number>(0);

// ---------------------------------------------------------------------------
// Original markup (kept byte-identical)
// ---------------------------------------------------------------------------

const STAGE_WRAPPER = 'flex min-h-0 justify-center';
const STAGE_IMG = 'max-w-full rounded-card object-contain shadow-pop';
const PHONE_IMG = 'max-h-28 self-center rounded-xl object-contain';

/** The original max-height class per context (Tailwind needs the literal strings). */
const STAGE_MAX_H: Record<QuestionImageContext, string> = {
  question: 'max-h-[clamp(10rem,32vh,26rem)]',
  'with-option-images': 'max-h-[clamp(6rem,18vh,14rem)]',
  reveal: 'max-h-[clamp(5rem,14vh,12rem)]',
  countdown: 'max-h-[clamp(10rem,38vh,30rem)]',
};

// ---------------------------------------------------------------------------
// Framed geometry
// ---------------------------------------------------------------------------

interface StageBox {
  /** The original clamp: min rem, preferred vh, max rem. */
  min: number;
  vh: number;
  max: number;
  /** Room left for the picture: `roomVh vh - roomRem rem` (caps large / xlarge). */
  roomVh: number;
  roomRem: number;
}

const STAGE_BOX: Record<QuestionImageContext, StageBox> = {
  // Header, prompt + timer and two rows of answer tiles take ≈ 27vh + 19.5rem.
  question: { min: 10, vh: 32, max: 26, roomVh: 73, roomRem: 19.5 },
  // Picture answers are tall too: ≈ 53vh + 13.5rem.
  'with-option-images': { min: 6, vh: 18, max: 14, roomVh: 47, roomRem: 13.5 },
  // The reveal panel needs most of the screen: grow only a little.
  reveal: { min: 5, vh: 14, max: 12, roomVh: 17, roomRem: 0 },
  // No answers yet; leave room for the label, prompt and the 3-2-1 dial.
  countdown: { min: 10, vh: 38, max: 30, roomVh: 100, roomRem: 30 },
};

const STAGE_SCALE: Record<StageImageFrame['size'], number> = { small: 0.7, medium: 1, large: 1.3, xlarge: 1.6 };

/** Fill frames are at most 16:9 (narrower when the space is). */
const FILL_ASPECT = 16 / 9;

const round = (n: number) => Math.round(n * 100) / 100;

/** `n` viewport-height units: real `vh`, or px of the preview's virtual screen. */
function vhUnit(n: number, vhPx: number | null): string {
  return vhPx ? `${round((n * vhPx) / 100)}px` : `${round(n)}vh`;
}

/**
 * CSS height of the stage box for a size preset in a context. `reservedPx` = screen height taken by
 * other UI (QuestionImageReservedSpace); it only lowers the cap of Large / Extra large, never below
 * Medium, so Small / Medium (and the original look) are unaffected.
 */
export function stageBoxHeight(size: StageImageFrame['size'], context: QuestionImageContext, vhPx: number | null = null, reservedPx = 0): string {
  const b = STAGE_BOX[context];
  const f = STAGE_SCALE[size];
  const medium = `clamp(${b.min}rem, ${vhUnit(b.vh, vhPx)}, ${b.max}rem)`;
  if (f === 1) return medium;
  if (f < 1) return `clamp(${round(b.min * f)}rem, ${vhUnit(b.vh * f, vhPx)}, ${round(b.max * f)}rem)`;
  const reserve = Number.isFinite(reservedPx) && reservedPx > 0 ? Math.round(reservedPx) : 0;
  const minus = [b.roomRem ? `${b.roomRem}rem` : null, reserve ? `${reserve}px` : null].filter((p): p is string => p !== null);
  const room = minus.length ? `calc(${vhUnit(b.roomVh, vhPx)} - ${minus.join(' - ')})` : vhUnit(b.roomVh, vhPx);
  return `max(${medium}, min(${vhUnit(b.vh * f, vhPx)}, ${room}, ${round(b.max * f)}rem))`;
}

/** CSS height of the phone box for a size preset. */
export function phoneBoxHeight(size: PhoneImageFrame['size'], vhPx: number | null = null): string {
  if (size === 'large') return `min(16rem, ${vhUnit(40, vhPx)})`;
  if (size === 'medium') return `min(11rem, ${vhUnit(30, vhPx)})`;
  return '7rem';
}

/** True when this view's settings render like the original (x / y are invisible then). */
export function isOriginalFrame(variant: 'stage' | 'phone', display: ImageDisplay): boolean {
  if (variant === 'stage') {
    const s = display.stage;
    return s.fit === 'contain' && s.zoom === 1 && s.size === 'medium';
  }
  const p = display.phone;
  return p.show && p.fit === 'contain' && p.zoom === 1 && p.size === 'small';
}

/** Join class lists without repeating a class (so a caller's "self-center" keeps the original markup). */
function mergeClasses(base: string, extra: string | undefined): string {
  if (!extra) return base;
  const seen = new Set(base.split(' '));
  const add = extra.split(/\s+/).filter((c) => c && !seen.has(c) && (seen.add(c), true));
  return add.length ? `${base} ${add.join(' ')}` : base;
}

/** Natural width / height of the picture once it has loaded (null before, and on the server). */
function useNaturalAspect(src: string) {
  const [loaded, setLoaded] = useState<{ src: string; aspect: number } | null>(null);
  const read = useCallback(
    (el: HTMLImageElement | null) => {
      if (!el || !el.complete || !el.naturalWidth || !el.naturalHeight) return;
      const aspect = el.naturalWidth / el.naturalHeight;
      setLoaded((prev) => (prev && prev.src === src && Math.abs(prev.aspect - aspect) < 1e-6 ? prev : { src, aspect }));
    },
    [src],
  );
  return {
    aspect: loaded && loaded.src === src ? loaded.aspect : null,
    // A cached picture is complete before onLoad could fire: read it while committing (before paint).
    ref: read,
    onLoad: (e: SyntheticEvent<HTMLImageElement>) => read(e.currentTarget),
  };
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function QuestionImage({ src, alt, display, variant, context = 'question', className }: QuestionImageProps) {
  const vhPx = useContext(QuestionImageViewport);
  const reservedPx = useContext(QuestionImageReservedSpace);
  const natural = useNaturalAspect(src);
  const d = resolveImageDisplay(display);

  if (variant === 'phone' && !d.phone.show) return null;

  if (isOriginalFrame(variant, d)) {
    if (variant === 'phone') return <img src={src} alt={alt} className={mergeClasses(PHONE_IMG, className)} />;
    const maxH = STAGE_MAX_H[context];
    return (
      <div className={mergeClasses(STAGE_WRAPPER, className)}>
        <img
          src={src}
          alt={alt}
          className={`${STAGE_IMG} ${maxH}`}
          // Previews only: the same clamp, measured on the virtual screen.
          style={vhPx ? { maxHeight: stageBoxHeight('medium', context, vhPx) } : undefined}
        />
      </div>
    );
  }

  const frame = variant === 'stage' ? d.stage : d.phone;
  const height = variant === 'stage' ? stageBoxHeight(d.stage.size, context, vhPx, reservedPx) : phoneBoxHeight(d.phone.size, vhPx);
  const cover = frame.fit === 'cover';
  const aspect = cover ? FILL_ASPECT : natural.aspect;
  const box: CSSProperties = aspect
    ? cover
      ? { height, width: `min(100%, calc(${height} * ${round(aspect)}))` }
      : { width: `min(100%, calc(${height} * ${round(aspect * 1000) / 1000}))`, aspectRatio: `${round(aspect * 1000) / 1000}` }
    : // Fit, before the picture has loaded: reserve the height (nothing is visible yet).
      { height, width: `min(100%, calc(${height} * ${round(FILL_ASPECT)}))` };
  const focal = `${frame.x}% ${frame.y}%`;
  const picture: CSSProperties = {
    objectFit: frame.fit,
    objectPosition: focal,
    ...(frame.zoom !== 1 ? { transform: `scale(${frame.zoom})`, transformOrigin: focal } : null),
  };
  // The shadow belongs to the picture: only once the box has the picture's shape (Fill: always).
  const shadow = variant === 'stage' && (cover || natural.aspect !== null) ? ' shadow-pop' : '';

  const img = <img ref={natural.ref} src={src} alt={alt} onLoad={natural.onLoad} className="block h-full w-full" style={picture} />;

  if (variant === 'phone') {
    return (
      <div data-image-frame="phone" className={mergeClasses('relative min-w-0 max-w-full self-center overflow-hidden rounded-xl', className)} style={box}>
        {img}
      </div>
    );
  }
  return (
    <div className={mergeClasses(STAGE_WRAPPER, className)}>
      <div data-image-frame="stage" className={`relative min-w-0 max-w-full self-center overflow-hidden rounded-card${shadow}`} style={box}>
        {img}
      </div>
    </div>
  );
}
