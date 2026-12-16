/**
 * ImageDisplayDialog — "Adjust image": frame the question's picture separately for the big screen
 * (host + projector) and for players' phones (shared/imageDisplay.ts).
 *
 *   [ Big screen | Phones ]
 *   ┌ live preview (real game components) ┐   Fit: [Whole picture | Fill the frame]
 *   │   drag the picture to move it       │   Size: Small · Medium · Large · Extra large
 *   └─────────────────────────────────────┘   Zoom ─────●──  Focus point: across / down
 *                                              Reset to original            [Cancel] [Save]
 *
 *  - Previews render QuestionStage / PhonePreview with the draft settings through <QuestionImage/>,
 *    on a virtual 1920×1080 screen / phone, so sizes match a real projector and phone.
 *  - Below lg (phones, tablets) preview and controls stack; the preview stays pinned to the top of
 *    the dialog body (capped to ~36% of the screen height) while the controls scroll under it, so
 *    every change is visible as it is made (see PANEL below).
 *  - The picture can be dragged (pointer events: mouse, touch and pen; the drag handle has
 *    touch-action: none so the page doesn't scroll), nudged with the arrow keys (Shift = bigger
 *    steps), or placed with the two focus-point sliders.
 *  - Nothing changes until Save, which hands the settings to the normal autosave (null when they
 *    equal the original look). Cancel / Esc discards.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import {
  DEFAULT_IMAGE_DISPLAY,
  IMAGE_ZOOM,
  resolveImageDisplay,
  type ImageDisplay,
  type ImageFit,
  type PhoneImageFrame,
  type PhoneImageSize,
  type StageImageFrame,
  type StageImageSize,
} from '../../../../../shared/imageDisplay.ts';
import { QuestionStage, StageBackground, TimerRing } from '../../../game-ui/index.ts';
import { Badge, Button, cx, Dialog, IconButton, IconMinus, IconMonitor, IconPhone, IconPlus, IconRefresh, Switch, Tabs, type IconProps } from '../../../ui/index.ts';
import { formatZoom, normalizeImageDisplay, sameImageDisplay, toPublicQuestion, type QuestionContent } from '../editorModel.ts';
import { PHONE_VIEWPORT_H, PhonePreview, ScaledCanvas } from './PreviewFrames.tsx';

/** Crop-frame icon (same 24×24, 2px stroke style as ui/icons.tsx). */
export function IconFrame({ size = 20, className, ...rest }: IconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className}
      {...rest}
    >
      <path d="M6 2v14a2 2 0 0 0 2 2h14" />
      <path d="M18 22V8a2 2 0 0 0-2-2H2" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------

type Frame = StageImageFrame | PhoneImageFrame;

/** Whether dragging / the focus point changes anything (Fit at 1× shows the whole picture). */
export function canReposition(frame: Pick<Frame, 'fit' | 'zoom'>): boolean {
  return frame.fit === 'cover' || frame.zoom > 1;
}

/**
 * How many focus-point percent one screen pixel of drag is worth, per axis, for a picture of
 * natural size natW×natH in a box of boxW×boxH (any consistent unit — the caller uses the box's
 * on-screen size and pointer deltas, so the preview's scale cancels out).
 *
 * With object-position x% the picture's offset is -x% of its overflow; zoom scales it around
 * x% of the box. Moving the focus point by 1% therefore moves the picture by
 * (zoom × overflow + (zoom - 1) × box) / 100 pixels. 0 = this axis can't move.
 */
export function focusPercentPerPixel(o: { boxW: number; boxH: number; natW: number; natH: number; fit: ImageFit; zoom: number }): { x: number; y: number } {
  let overW = 0;
  let overH = 0;
  if (o.fit === 'cover' && o.natW > 0 && o.natH > 0) {
    const s = Math.max(o.boxW / o.natW, o.boxH / o.natH);
    overW = Math.max(0, o.natW * s - o.boxW);
    overH = Math.max(0, o.natH * s - o.boxH);
  }
  const travelX = o.zoom * overW + (o.zoom - 1) * o.boxW;
  const travelY = o.zoom * overH + (o.zoom - 1) * o.boxH;
  return { x: travelX > 0.5 ? 100 / travelX : 0, y: travelY > 0.5 ? 100 / travelY : 0 };
}

/** New focus point after dragging the picture by (dx, dy) screen pixels from (x, y). */
export function dragFocus(start: { x: number; y: number }, delta: { dx: number; dy: number }, perPx: { x: number; y: number }): { x: number; y: number } {
  const clamp = (n: number) => Math.round(Math.min(100, Math.max(0, n)) * 10) / 10;
  // Dragging the picture right reveals more of its left side: the focus point moves left.
  return { x: clamp(start.x - delta.dx * perPx.x), y: clamp(start.y - delta.dy * perPx.y) };
}

function positionText(v: number, low: string, high: string): string {
  if (v <= 0) return `${low} edge`;
  if (v >= 100) return `${high} edge`;
  if (Math.abs(v - 50) < 0.05) return 'Centre';
  return `${Math.round(v)}% from the ${low.toLowerCase()}`;
}

const STAGE_SIZES: readonly { value: StageImageSize; label: string }[] = [
  { value: 'small', label: 'Small' },
  { value: 'medium', label: 'Medium' },
  { value: 'large', label: 'Large' },
  { value: 'xlarge', label: 'Extra large' },
];
const PHONE_SIZES: readonly { value: PhoneImageSize; label: string }[] = [
  { value: 'small', label: 'Small' },
  { value: 'medium', label: 'Medium' },
  { value: 'large', label: 'Large' },
];
const FITS: readonly { value: ImageFit; label: string }[] = [
  { value: 'contain', label: 'Whole picture' },
  { value: 'cover', label: 'Fill the frame' },
];

const isOriginalStage = (f: StageImageFrame) => JSON.stringify(f) === JSON.stringify(DEFAULT_IMAGE_DISPLAY.stage);
const isOriginalPhone = (f: PhoneImageFrame) => JSON.stringify(f) === JSON.stringify(DEFAULT_IMAGE_DISPLAY.phone);

// ---------------------------------------------------------------------------
// Small controls (ui-kit look: Tabs' pill segments, fields' labels)
// ---------------------------------------------------------------------------

const LABEL = 'text-sm font-semibold text-ink';
const HINT = 'text-sm text-ink-muted';

// Layout of each tab panel. From lg: preview column | controls column. Below lg (phones, tablets)
// the two stack, and the preview stays pinned to the top of the dialog body while the controls
// scroll underneath it, so every change (zoom, size, fit, focus point) is visible as it is made:
//  - the panel is a flex column (not a grid: a grid item's sticky range would be its own row);
//  - the preview column becomes `display: contents`, so its preview is a direct flex item whose
//    sticky range is the whole panel, and its long note can move below the controls (order-last);
//  - previews are capped to ~36% of the screen height so the preview and the control being
//    changed fit on screen together (landscape phones included).
// -top-3 / -mt-3 / pt-3 make the pinned preview's background cover the dialog body's top padding
// whether or not the browser deflates the sticky area by that padding.
const PANEL = 'flex flex-col gap-6 lg:grid lg:grid-cols-[minmax(0,1fr)_19rem]';
const PREVIEW_COLUMN = 'flex min-w-0 flex-col gap-2 max-lg:contents';
const PINNED_PREVIEW = 'max-lg:sticky max-lg:-top-3 max-lg:z-10 max-lg:-mt-3 max-lg:bg-surface max-lg:pt-3 max-lg:pb-3';
/** Pulls a hint up under the pinned preview (the panel's gap is meant for the controls). */
const UNDER_PREVIEW = 'max-lg:-mt-4';

function ChoiceGroup<T extends string>({
  legend,
  value,
  options,
  onChange,
  columns,
  hint,
}: {
  legend: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
  columns: string;
  hint?: ReactNode;
}) {
  const name = useId();
  return (
    <fieldset className="min-w-0">
      <legend className={LABEL}>{legend}</legend>
      <div className={cx('mt-2 grid gap-1 rounded-2xl bg-stage-100 p-1', columns)}>
        {options.map((o) => {
          const selected = o.value === value;
          return (
            <label
              key={o.value}
              className={cx(
                'flex min-h-12 cursor-pointer items-center justify-center rounded-xl px-2 text-center text-sm font-semibold leading-tight transition-colors',
                'has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-cobalt',
                'has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50',
                selected ? 'bg-surface text-ink shadow-[0_1px_0_0_var(--color-line-strong)]' : 'text-ink-muted hover:text-ink',
              )}
            >
              <input type="radio" name={name} value={o.value} checked={selected} onChange={() => onChange(o.value)} className="sr-only" />
              {o.label}
            </label>
          );
        })}
      </div>
      {hint ? <p className={cx(HINT, 'mt-1.5')}>{hint}</p> : null}
    </fieldset>
  );
}

function RangeField({
  label,
  value,
  min,
  max,
  step,
  valueText,
  onChange,
  before,
  after,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  valueText: string;
  onChange: (v: number) => void;
  before?: ReactNode;
  after?: ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className={LABEL}>
          {label}
        </label>
        <output htmlFor={id} className="text-sm font-semibold tabular-nums text-ink-muted">
          {valueText}
        </output>
      </div>
      <div className="flex items-center gap-2">
        {before}
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          aria-valuetext={valueText}
          onChange={(e) => onChange(Number(e.target.value))}
          className="h-11 min-w-0 flex-1 cursor-pointer accent-ink disabled:cursor-not-allowed"
        />
        {after}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Preview with a drag handle over the picture
// ---------------------------------------------------------------------------

interface HandleRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * The preview itself is decorative and inert (its answer buttons must not take focus or clicks);
 * a transparent handle is laid exactly over the rendered picture frame and does the dragging.
 */
function DragPreview({
  children,
  frame,
  movable,
  onMove,
  label,
  hintId,
}: {
  children: ReactNode;
  frame: Frame;
  movable: boolean;
  onMove: (pos: { x: number; y: number }) => void;
  label: string;
  hintId: string;
}) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState<HandleRect | null>(null);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ pointerId: number; startX: number; startY: number; x: number; y: number; perPx: { x: number; y: number } } | null>(null);

  const findFrame = () => surfaceRef.current?.querySelector<HTMLElement>('[data-image-frame]') ?? null;

  const measure = () => {
    const surface = surfaceRef.current;
    const el = findFrame();
    if (!surface || !el) {
      setRect((r) => (r === null ? r : null));
      return;
    }
    const s = surface.getBoundingClientRect();
    const f = el.getBoundingClientRect();
    const next = { left: f.left - s.left, top: f.top - s.top, width: f.width, height: f.height };
    setRect((r) =>
      r && Math.abs(r.left - next.left) < 0.5 && Math.abs(r.top - next.top) < 0.5 && Math.abs(r.width - next.width) < 0.5 && Math.abs(r.height - next.height) < 0.5
        ? r
        : next,
    );
  };

  // Re-measure after every render (settings changed) and whenever the preview or the picture
  // frame resizes (window resize, the picture finishing loading).
  useLayoutEffect(measure);
  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(surface);
    let observed: HTMLElement | null = null;
    const mo = new MutationObserver(() => {
      const el = findFrame();
      if (el !== observed) {
        if (observed) ro.unobserve(observed);
        if (el) ro.observe(el);
        observed = el;
      }
      measure();
    });
    mo.observe(surface, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class'] });
    const first = findFrame();
    if (first) {
      ro.observe(first);
      observed = first;
    }
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (!movable || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const el = findFrame();
    const img = el?.querySelector('img');
    if (!el || !img) return;
    const box = el.getBoundingClientRect();
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      x: frame.x,
      y: frame.y,
      perPx: focusPercentPerPixel({ boxW: box.width, boxH: box.height, natW: img.naturalWidth, natH: img.naturalHeight, fit: frame.fit, zoom: frame.zoom }),
    };
    setDragging(true);
  }

  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    onMove(dragFocus(d, { dx: e.clientX - d.startX, dy: e.clientY - d.startY }, d.perPx));
  }

  function endDrag(e: ReactPointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId !== e.pointerId) return;
    drag.current = null;
    setDragging(false);
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const step = e.shiftKey ? 10 : 2;
    // Arrow = the direction the picture moves (like dragging it).
    const moves: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    const m = moves[e.key];
    if (!m) return;
    e.preventDefault();
    const clamp = (n: number) => Math.min(100, Math.max(0, n));
    onMove({ x: clamp(frame.x + m[0]), y: clamp(frame.y + m[1]) });
  }

  return (
    <div ref={surfaceRef} className="relative" onDragStart={(e) => e.preventDefault()}>
      <div aria-hidden="true" inert className="select-none">
        {children}
      </div>
      {movable && rect && rect.width > 0 ? (
        <div
          tabIndex={0}
          role="group"
          aria-roledescription="movable picture"
          aria-label={`${label}: focus point ${Math.round(frame.x)}% across, ${Math.round(frame.y)}% down`}
          aria-describedby={hintId}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
          onKeyDown={onKeyDown}
          className={cx(
            'absolute touch-none select-none rounded-lg outline-2 -outline-offset-2 outline-dashed outline-white/80',
            'shadow-[0_0_0_1px_rgb(0_0_0/0.35)] focus-visible:outline-3 focus-visible:outline-solid focus-visible:outline-cobalt',
            dragging ? 'cursor-grabbing' : 'cursor-grab',
          )}
          style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
        />
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Dialog
// ---------------------------------------------------------------------------

export type ImageDisplayTab = 'stage' | 'phone';

export interface ImageDisplayEditorProps {
  questionId: string;
  /** The question as currently edited (prompt, answers, image); its framing is replaced by `draft`. */
  content: QuestionContent;
  index: number;
  total: number;
  draft: ImageDisplay;
  onChange: (update: (d: ImageDisplay) => ImageDisplay) => void;
  tab: ImageDisplayTab;
  onTabChange: (tab: ImageDisplayTab) => void;
}

/** The dialog's body (controlled): "Big screen" / "Phones" tabs with previews and controls. */
export function ImageDisplayEditor({ questionId, content, index, total, draft, onChange, tab, onTabChange }: ImageDisplayEditorProps) {
  const stageHint = useId();
  const phoneHint = useId();
  const setDraft = onChange;

  const setStage = (patch: Partial<StageImageFrame>) => setDraft((d) => resolveImageDisplay({ ...d, stage: { ...d.stage, ...patch } }));
  const setPhone = (patch: Partial<PhoneImageFrame>) => setDraft((d) => resolveImageDisplay({ ...d, phone: { ...d.phone, ...patch } }));

  const pub = toPublicQuestion(questionId, { ...content, imageDisplay: draft }, index, total);
  const noop = () => undefined;

  const zoomControl = (zoom: number, set: (z: number) => void) => (
    <RangeField
      label="Zoom"
      value={zoom}
      min={IMAGE_ZOOM.min}
      max={IMAGE_ZOOM.max}
      step={IMAGE_ZOOM.step}
      valueText={formatZoom(zoom)}
      onChange={set}
      before={<IconButton label="Zoom out" icon={<IconMinus size={18} />} size="sm" onClick={() => set(Math.round((zoom - 0.1) * 100) / 100)} disabled={zoom <= IMAGE_ZOOM.min} />}
      after={<IconButton label="Zoom in" icon={<IconPlus size={18} />} size="sm" onClick={() => set(Math.round((zoom + 0.1) * 100) / 100)} disabled={zoom >= IMAGE_ZOOM.max} />}
    />
  );

  const positionControls = (frame: Frame, set: (patch: { x?: number; y?: number }) => void) => {
    const movable = canReposition(frame);
    return (
      <fieldset disabled={!movable} className="flex min-w-0 flex-col gap-2">
        <legend className={LABEL}>Focus point</legend>
        <p className={cx(HINT, '-mt-0.5')}>{movable ? 'The part of the picture that stays in view.' : 'Zoom in or choose “Fill the frame” to move the picture.'}</p>
        <RangeField label="Across" value={frame.x} min={0} max={100} step={1} valueText={positionText(frame.x, 'Left', 'Right')} onChange={(x) => set({ x })} />
        <RangeField label="Down" value={frame.y} min={0} max={100} step={1} valueText={positionText(frame.y, 'Top', 'Bottom')} onChange={(y) => set({ y })} />
        <Button size="sm" variant="ghost" className="self-start" onClick={() => set({ x: 50, y: 50 })} disabled={frame.x === 50 && frame.y === 50}>
          Centre the picture
        </Button>
      </fieldset>
    );
  };

  const stageMovable = canReposition(draft.stage);
  const stagePanel = (
    <div className={PANEL}>
      <div className={PREVIEW_COLUMN}>
        <div className={PINNED_PREVIEW}>
          {/* 16:9, so 64dvh wide = 36dvh tall. */}
          <div className="mx-auto w-full max-lg:max-w-[64dvh]">
            <DragPreview frame={draft.stage} movable={stageMovable} onMove={setStage} label="Big screen picture" hintId={stageHint}>
              <ScaledCanvas>
                <StageBackground fullHeight={false} decorations={false} className="flex h-full flex-col p-14">
                  <QuestionStage question={pub} timer={<TimerRing deadline={null} durationMs={pub.durationSec * 1000} announce={false} size={150} />} />
                </StageBackground>
              </ScaledCanvas>
            </DragPreview>
          </div>
        </div>
        {stageMovable ? (
          <p id={stageHint} className={cx(HINT, UNDER_PREVIEW)}>
            Drag the picture to move it, or select it and use the arrow keys.
          </p>
        ) : null}
        <p className={cx(HINT, 'max-lg:order-last')}>
          Shown on a 1080p screen. The same framing is used during the 3-2-1 countdown; the picture is smaller once the answer is revealed.
        </p>
      </div>
      <div className="flex min-w-0 flex-col gap-5">
        <ChoiceGroup
          legend="Fit"
          value={draft.stage.fit}
          options={FITS}
          columns="grid-cols-2"
          onChange={(fit) => setStage({ fit })}
          hint={draft.stage.fit === 'cover' ? 'Fills a wide frame; the edges may be cropped.' : 'Nothing is cut off.'}
        />
        <ChoiceGroup
          legend="Size"
          value={draft.stage.size}
          options={STAGE_SIZES}
          columns="grid-cols-2 sm:grid-cols-4 lg:grid-cols-2"
          onChange={(size) => setStage({ size })}
          hint="Medium is the original size. Bigger sizes grow only when the screen has room to spare (on smaller screens they stay close to Medium)."
        />
        {zoomControl(draft.stage.zoom, (zoom) => setStage({ zoom }))}
        {positionControls(draft.stage, setStage)}
        <Button
          size="sm"
          variant="secondary"
          className="self-start"
          icon={<IconRefresh size={16} />}
          onClick={() => setDraft((d) => ({ ...d, stage: { ...DEFAULT_IMAGE_DISPLAY.stage } }))}
          disabled={isOriginalStage(draft.stage)}
        >
          Reset to original
        </Button>
      </div>
    </div>
  );

  const phoneOn = draft.phone.show;
  const phonePanel = (
    <div className={PANEL}>
      <div className={cx(PREVIEW_COLUMN, 'items-center')}>
        <div className={cx('flex w-full justify-center', PINNED_PREVIEW)}>
          {/* The phone is 320×658, so 17.5dvh wide ≈ 36dvh tall (short screens); from lg it has room. */}
          <div className="w-full max-w-[min(13rem,17.5dvh)] sm:max-w-[min(15rem,17.5dvh)] lg:max-w-[15rem]">
            <DragPreview frame={draft.phone} movable={phoneOn && canReposition(draft.phone)} onMove={setPhone} label="Phone picture" hintId={phoneHint}>
              <ScaledCanvas width={320} height={658} viewportHeight={PHONE_VIEWPORT_H} className="rounded-none! bg-transparent! shadow-none! ring-0!">
                <PhonePreview question={pub} correctIds={[]} showCorrect={false} selected={[]} onSelect={noop} />
              </ScaledCanvas>
            </DragPreview>
          </div>
        </div>
        <p id={phoneHint} className={cx(HINT, UNDER_PREVIEW, 'text-center')}>
          {!phoneOn
            ? 'Players see the question and answers only; the picture stays on the big screen.'
            : canReposition(draft.phone)
              ? 'Drag the picture to move it, or select it and use the arrow keys.'
              : 'How players see the question on their phones.'}
        </p>
      </div>
      <div className="flex min-w-0 flex-col gap-5">
        <Switch
          checked={phoneOn}
          onChange={(show) => setPhone({ show })}
          label="Show on phones"
          description="Turn off for pictures that are too detailed for a small screen."
        />
        <fieldset disabled={!phoneOn} className="flex min-w-0 flex-col gap-5">
          <legend className="sr-only">Phone framing</legend>
          <ChoiceGroup
            legend="Fit"
            value={draft.phone.fit}
            options={FITS}
            columns="grid-cols-2"
            onChange={(fit) => setPhone({ fit })}
            hint={draft.phone.fit === 'cover' ? 'Fills a wide frame; the edges may be cropped.' : 'Nothing is cut off.'}
          />
          <ChoiceGroup
            legend="Size"
            value={draft.phone.size}
            options={PHONE_SIZES}
            columns="grid-cols-3"
            onChange={(size) => setPhone({ size })}
            hint="Small is the original size. Bigger pictures push the answers further down."
          />
          {zoomControl(draft.phone.zoom, (zoom) => setPhone({ zoom }))}
          {positionControls(draft.phone, setPhone)}
        </fieldset>
        <Button
          size="sm"
          variant="secondary"
          className="self-start"
          icon={<IconRefresh size={16} />}
          onClick={() => setDraft((d) => ({ ...d, phone: { ...DEFAULT_IMAGE_DISPLAY.phone } }))}
          disabled={isOriginalPhone(draft.phone)}
        >
          Reset to original
        </Button>
      </div>
    </div>
  );

  const customBadge = (on: boolean) =>
    on ? (
      <Badge tone="info" className="ml-0.5">
        Custom
      </Badge>
    ) : null;

  return (
    <Tabs
      label="Where the picture is shown"
      value={tab}
      onChange={(id) => onTabChange(id as ImageDisplayTab)}
      items={[
        {
          id: 'stage',
          label: (
            <>
              <IconMonitor size={18} /> Big screen
            </>
          ),
          badge: customBadge(!isOriginalStage(draft.stage)),
          content: stagePanel,
        },
        {
          id: 'phone',
          label: (
            <>
              <IconPhone size={18} /> Phones
            </>
          ),
          badge: customBadge(!isOriginalPhone(draft.phone)),
          content: phonePanel,
        },
      ]}
    />
  );
}

export interface ImageDisplayDialogProps {
  /** Mount it only while open (the draft starts from `content` every time it opens). */
  open: boolean;
  onClose: () => void;
  questionId: string;
  /** The question as currently edited (prompt, answers, image and its framing). */
  content: QuestionContent;
  index: number;
  total: number;
  /** Save: null = the original look. */
  onSave: (display: ImageDisplay | null) => void;
}

export function ImageDisplayDialog({ open, onClose, questionId, content, index, total, onSave }: ImageDisplayDialogProps) {
  const [openedWith] = useState(() => normalizeImageDisplay(content.imageDisplay));
  const [draft, setDraft] = useState<ImageDisplay>(() => resolveImageDisplay(content.imageDisplay));
  const [tab, setTab] = useState<ImageDisplayTab>('stage');
  // A co-editor saved different framing while this was open (their change reached the editor).
  const remoteChanged = !sameImageDisplay(openedWith, content.imageDisplay);

  function save() {
    onSave(normalizeImageDisplay(draft));
    onClose();
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      className="lg:max-w-5xl"
      title="Adjust image"
      // Kept short: on a phone every header line is taken from the room the preview and controls share.
      description="Frame the picture separately for the big screen and for phones."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save}>
            Save
          </Button>
        </>
      }
    >
      {remoteChanged ? (
        <p role="status" className="mb-4 rounded-control border border-warn/30 bg-warn-soft px-4 py-3 text-sm font-medium text-warn">
          Someone else changed this picture’s framing while you had this open. Saving replaces their version with yours.
        </p>
      ) : null}
      <ImageDisplayEditor
        questionId={questionId}
        content={content}
        index={index}
        total={total}
        draft={draft}
        onChange={setDraft}
        tab={tab}
        onTabChange={setTab}
      />
    </Dialog>
  );
}
