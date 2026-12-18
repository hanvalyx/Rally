/**
 * The crop stage of the character editor: the photo (canvas, drawn with paintStage = the exact
 * renderHeadRGBA transform, scaled into the stage) under a guide overlay (SVG in head-px space):
 *  - everything the saved head drops is dimmed: outside the head mask (headMaskPath) and the fade
 *    below the chin, so the bright area is exactly what the character wears;
 *  - the hat-brim line ("Hairline here", HEAD_IMAGE.hatLine) and the chin line ("Chin here",
 *    HEAD_IMAGE.chinLine), plus the face's centre line.
 *
 * Input: drag with mouse / pen / finger (pointer capture, touch-action: none), pinch with two fingers,
 * Ctrl/⌘ + wheel (also a trackpad pinch) zooms around the pointer, and when focused the keyboard
 * (keyToCropAction: arrows move, Shift = bigger steps, + / − zoom, [ / ] rotate). Every input becomes
 * CropActions for the parent's cropReducer.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { HEAD_IMAGE, type CastCrop } from '../../../../shared/cast.ts';
import { HEAD_MASK, headMaskPath, type HeadMaskShape } from '../../cast/headMask.ts';
import { cx } from '../../ui/cx.ts';
import { gestureStep, keyToCropAction, STAGE_VIEWBOX, stageToHead, type CropAction, type Point } from './cropModel.ts';
import { paintStage } from './photo.ts';

export interface CropStageProps {
  /** The (processed) source photo on a canvas; null = nothing to draw yet (guides only). */
  source: CanvasImageSource | null;
  srcWidth: number;
  srcHeight: number;
  crop: CastCrop;
  shape: HeadMaskShape;
  /** Edits from the stage; `via` tells keyboard nudges (worth announcing) from pointer drags. */
  onAction: (actions: CropAction[], via: 'pointer' | 'keyboard' | 'wheel') => void;
  /** Accessible name of the stage. */
  label?: string;
  /** id of the visible usage hint. */
  describedBy?: string;
  disabled?: boolean;
  className?: string;
}

const S = HEAD_IMAGE.size;
/** Dim colour for what the head drops (a deep pine that reads on both themes' stages). */
const DIM = '#03160e';

export function CropStage({ source, srcWidth, srcHeight, crop, shape, onAction, label = 'Photo position', describedBy, disabled, className }: CropStageProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const [cssSize, setCssSize] = useState(0);
  const [dragging, setDragging] = useState(false);
  const onActionRef = useRef(onAction);
  onActionRef.current = onAction;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  // Track the stage's CSS size (it is fluid: full width on phones).
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => setCssSize(el.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Draw at most once per frame (every drag step re-renders with a new crop).
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || cssSize <= 0) return;
    const raf = requestAnimationFrame(() => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const px = Math.max(1, Math.round(cssSize * dpr));
      if (canvas.width !== px || canvas.height !== px) {
        canvas.width = px;
        canvas.height = px;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      if (!source) {
        ctx.clearRect(0, 0, px, px);
        return;
      }
      paintStage(ctx, source, srcWidth, srcHeight, crop, px);
    });
    return () => cancelAnimationFrame(raf);
  }, [source, srcWidth, srcHeight, crop, cssSize]);

  // Ctrl/⌘ + wheel (and trackpad pinch, which browsers report that way) zooms around the pointer.
  // Plain wheel keeps scrolling the dialog. Needs a non-passive listener to cancel page zoom.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) || disabledRef.current) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const anchor = stageToHead({ x: e.clientX - r.left, y: e.clientY - r.top }, r.width);
      const factor = Math.exp(Math.max(-0.25, Math.min(0.25, -e.deltaY * 0.01)));
      onActionRef.current([{ type: 'zoomBy', factor, anchor }], 'wheel');
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const local = (e: ReactPointerEvent): Point => {
    const r = wrapRef.current?.getBoundingClientRect();
    return r ? { x: e.clientX - r.left, y: e.clientY - r.top } : { x: e.clientX, y: e.clientY };
  };

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (disabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* capture is a nicety */
    }
    pointers.current.set(e.pointerId, local(e));
    setDragging(true);
  }

  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    const map = pointers.current;
    if (!map.has(e.pointerId)) return;
    const prev = [...map.values()].slice(0, 2);
    map.set(e.pointerId, local(e));
    const next = [...map.values()].slice(0, 2);
    const actions = gestureStep(prev, next, wrapRef.current?.getBoundingClientRect().width || cssSize);
    if (actions.length > 0) onAction(actions, 'pointer');
  }

  function endPointer(e: ReactPointerEvent<HTMLDivElement>) {
    const map = pointers.current;
    if (!map.delete(e.pointerId)) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* already released */
    }
    if (map.size === 0) setDragging(false);
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (disabled || e.altKey || e.ctrlKey || e.metaKey) return;
    const action = keyToCropAction(e.key, e.shiftKey);
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    onAction([action], 'keyboard');
  }

  return (
    <div
      ref={wrapRef}
      // 'application' so screen readers hand the arrow / + / − / [ ] keys to the stage instead of using
      // them to browse (the keys are explained by aria-describedby; the sliders, ± buttons and the move
      // pad offer the same actions as ordinary controls).
      role="application"
      aria-roledescription="photo positioner"
      aria-label={label}
      aria-describedby={describedBy}
      aria-disabled={disabled || undefined}
      tabIndex={disabled ? -1 : 0}
      data-cast-stage=""
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endPointer}
      onPointerCancel={endPointer}
      onLostPointerCapture={endPointer}
      onKeyDown={onKeyDown}
      className={cx(
        'relative aspect-square w-full touch-none select-none overflow-hidden rounded-card ring-1 ring-ink/15',
        'focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-cobalt',
        disabled ? 'cursor-not-allowed opacity-70' : dragging ? 'cursor-grabbing' : 'cursor-grab',
        className,
      )}
      style={{
        // Transparency checkerboard on the stage colour: removed background shows as squares.
        backgroundColor: 'var(--color-stage-800)',
        backgroundImage: 'repeating-conic-gradient(rgb(255 255 255 / 0.08) 0 25%, transparent 0 50%)',
        backgroundSize: '24px 24px',
      }}
    >
      <canvas ref={canvasRef} aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" />
      <StageGuides shape={shape} />
    </div>
  );
}

/** The guide overlay (decorative; the usage hint carries the meaning). */
export function StageGuides({ shape }: { shape: HeadMaskShape }) {
  const raw = useId();
  const id = `cast-guide-${raw.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [vx, vy, vw, vh] = STAGE_VIEWBOX;
  const maskPath = headMaskPath(S, shape);
  const outer = `M ${vx} ${vy} H ${vx + vw} V ${vy + vh} H ${vx} Z`;
  const hatY = HEAD_IMAGE.hatLine * S;
  const chinY = HEAD_IMAGE.chinLine * S;
  const fadeTop = HEAD_MASK.chinFadeStart * S;
  const fadeBottom = HEAD_MASK.chinFadeEnd * S;
  return (
    <svg
      viewBox={STAGE_VIEWBOX.join(' ')}
      aria-hidden="true"
      focusable="false"
      className="pointer-events-none absolute inset-0 h-full w-full"
      data-cast-guides={shape}
    >
      <defs>
        <clipPath id={`${id}-clip`}>
          <path d={maskPath} />
        </clipPath>
        <linearGradient id={`${id}-fade`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={DIM} stopOpacity="0" />
          <stop offset="1" stopColor={DIM} stopOpacity="0.62" />
        </linearGradient>
      </defs>
      {/* What the saved head drops: outside the head shape, and the fade under the chin. */}
      <path d={`${outer} ${maskPath}`} fillRule="evenodd" fill={DIM} fillOpacity="0.62" />
      <g clipPath={`url(#${id}-clip)`}>
        <rect x={0} y={fadeTop} width={S} height={fadeBottom - fadeTop} fill={`url(#${id}-fade)`} />
        <rect x={0} y={fadeBottom} width={S} height={S - fadeBottom + 40} fill={DIM} fillOpacity="0.62" />
      </g>
      {/* Head square and head outline. */}
      <rect x={0} y={0} width={S} height={S} fill="none" stroke="#fff" strokeOpacity="0.3" strokeWidth="1.5" strokeDasharray="5 7" vectorEffect="non-scaling-stroke" />
      <path d={maskPath} fill="none" stroke="#fff" strokeOpacity="0.85" strokeWidth="2" strokeDasharray="9 7" vectorEffect="non-scaling-stroke" />
      {/* Face centre line. */}
      <line x1={S / 2} x2={S / 2} y1={hatY} y2={chinY} stroke="#fff" strokeOpacity="0.45" strokeWidth="1.5" strokeDasharray="3 7" vectorEffect="non-scaling-stroke" />
      {/* Hat brim → hairline. Its label sits above the line, where the hat covers the head anyway. */}
      <GuideLine y={hatY} color="#ffd23f" text="Hairline here" sub="hat brim" />
      {/* Chin. Its label sits below the line, in the fade under the collar, so the chin stays visible. */}
      <GuideLine y={chinY} color="#ff9aa4" text="Chin here" sub="fur collar" below />
    </svg>
  );
}

function GuideLine({ y, color, text, sub, below = false }: { y: number; color: string; text: string; sub: string; below?: boolean }) {
  const x0 = 0.05 * S;
  const x1 = 0.95 * S;
  return (
    <g>
      <line x1={x0} x2={x1} y1={y} y2={y} stroke={DIM} strokeOpacity="0.55" strokeWidth="5" vectorEffect="non-scaling-stroke" />
      <line x1={x0} x2={x1} y1={y} y2={y} stroke={color} strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
      <circle cx={x0} cy={y} r={6} fill={color} />
      <circle cx={x1} cy={y} r={6} fill={color} />
      <text
        x={x0 + 2}
        y={below ? y + 31 : y - 10}
        fill={color}
        stroke={DIM}
        strokeWidth="6"
        strokeLinejoin="round"
        paintOrder="stroke"
        fontSize="27"
        fontWeight="800"
        fontFamily="inherit"
      >
        {text}
        <tspan fontSize="20" fontWeight="600" dx="8" fillOpacity="0.85">
          ({sub})
        </tspan>
      </text>
    </g>
  );
}
