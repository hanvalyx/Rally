/**
 * "Adjust" dialog of the Christmas cast editor: place a photo's face under the Santa hat.
 *
 *  - Opens with a new photo (Upload photo: decode → downscale → plain-background removal → Auto-fit)
 *    or with the saved source (Adjust: same crop as saved).
 *  - Left: the crop stage (drag / pinch / keys) under the head guides, Zoom + Straighten sliders with
 *    ± buttons, a move pad (hold to repeat, Shift = bigger steps), Auto-fit (suggestCrop) and Reset.
 *  - Under the stage: gentle placement hints (fitHints: chin under the collar, forehead under the hat,
 *    hair outside the head shape) or "Looks good".
 *  - Right: the live preview — the head rendered with renderHeadRGBA's exact transform (paintHead) worn
 *    by the actual character, plus a mini sleigh with the other character — and, for a new photo, the
 *    "Remove plain background" switch with before / after thumbnails.
 *  - Save renders the final 512 px head PNG (renderHeadRGBA × head mask × background alpha) and PUTs
 *    it with the processed source (new photos) and meta { crop, removeBackground }, with progress and
 *    errors. A head that would come out (almost) empty can't be saved ('empty' hint). Closing with
 *    unsaved changes asks first; so does leaving the page, whether by an in-app navigation or the Back
 *    button (useBlocker) or by closing / reloading the tab (beforeunload).
 *
 * CastEditorDialog holds the state; CastEditorBody is the stateless body (server-rendered in tests).
 */
import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { useBlocker } from 'react-router';
import { CAST_CROP_LIMITS, type CastCrop, type CastMemberEditable, type CastMemberView, type CastSlot } from '../../../../shared/cast.ts';
import { maskShapeFor } from '../../cast/process.ts';
import type { HeadMaskShape } from '../../cast/headMask.ts';
import { ChristmasCast, CastCharacter } from '../../game-ui/cast/ChristmasCast.tsx';
import { errorMessage } from '../../lib/api.ts';
import {
  Button,
  buttonClasses,
  ConfirmDialog,
  cx,
  Dialog,
  IconAlert,
  IconButton,
  IconCheck,
  IconInfo,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconChevronUp,
  IconImage,
  IconMinus,
  IconPlus,
  IconRefresh,
  IconSparkle,
  Spinner,
  Switch,
  useReducedMotion,
} from '../../ui/index.ts';
import { loadMaxUploadBytes, uploadCastMember } from './castApi.ts';
import {
  applyCropActions,
  cropSummary,
  NUDGE,
  rotationText,
  roundCrop,
  sameCropish,
  sliderToZoom,
  validateCastMeta,
  ZOOM_SLIDER,
  zoomText,
  zoomToSlider,
  type CropAction,
} from './cropModel.ts';
import { CropStage } from './CropStage.tsx';
import {
  CastPhotoError,
  encodeHeadPng,
  encodeSource,
  FIT_HINT_TEXT,
  fitHints,
  fitOf,
  imageCanvas,
  landmarksOf,
  loadSavedPhoto,
  preparePhotoFile,
  sourceOf,
  thumbnailUrl,
  type EditorPhoto,
  type FitHint,
} from './photo.ts';
import { useHeadPreview } from './useHeadPreview.ts';

/** What opened the dialog. `nonce` changes for every new request (a new photo picked, Adjust again). */
export type EditorRequest = { kind: 'upload'; file: File; nonce: number } | { kind: 'adjust'; nonce: number };

export type EditorStatus = { kind: 'loading'; message: string } | { kind: 'error'; message: string } | { kind: 'ready' };

export const CAST_PRIVACY_LINE = 'These photos are shown to everyone who joins your games.';

/** Shown instead of the animate / pause controls when the device asks for reduced motion. */
export const REDUCED_MOTION_NOTE = 'Animation is off because your device asks for reduced motion.';

export const characterLabel = (slot: CastSlot) => `Character ${slot}`;

// ---------------------------------------------------------------------------
// Stateful dialog
// ---------------------------------------------------------------------------

export interface CastEditorDialogProps {
  /** null = closed. */
  request: EditorRequest | null;
  /** The saved state of the character being edited. */
  member: CastMemberEditable | null;
  /** The other character (shown beside it in the mini sleigh). */
  other: CastMemberView | null;
  /** A different photo was picked inside the dialog. */
  onPickFile: (file: File) => void;
  /** Saved: the server's new state of the character. */
  onSaved: (member: CastMemberEditable) => void;
  onClose: () => void;
}

const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 16));

export function CastEditorDialog({ request, member, other, onPickFile, onSaved, onClose }: CastEditorDialogProps) {
  const open = request !== null && member !== null;
  const reducedMotion = useReducedMotion();
  const [loadedStatus, setStatus] = useState<EditorStatus>({ kind: 'loading', message: 'Opening your photo…' });
  const [loadedPhoto, setPhoto] = useState<EditorPhoto | null>(null);
  const [removeBackground, setRemoveBackground] = useState(true);
  const [crop, setCrop] = useState<CastCrop>(() => member?.crop ?? { zoom: 1, x: 0, y: 0, rotation: 0 });
  const [startCrop, setStartCrop] = useState<CastCrop>(crop);
  const [touched, setTouched] = useState(false);
  const [thumbs, setThumbs] = useState<{ before: string; after: string } | null>(null);
  const [saving, setSaving] = useState<{ progress: number; label: string } | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [animated, setAnimated] = useState(!reducedMotion);
  const [announce, setAnnounce] = useState('');
  const [retry, setRetry] = useState(0);
  /** The request whose photo the state below belongs to (a newer request renders as "loading" at once). */
  const [loadedNonce, setLoadedNonce] = useState<number | null>(null);
  const memberRef = useRef(member);
  memberRef.current = member;
  const saveAbort = useRef<AbortController | null>(null);
  const speakNext = useRef(false);

  // Load the photo for every new request (or Retry).
  const nonce = request?.nonce;
  useEffect(() => {
    const m = memberRef.current;
    if (!request || !m) return;
    let live = true;
    const ctrl = new AbortController();
    saveAbort.current?.abort();
    setLoadedNonce(request.nonce);
    setPhoto(null);
    setThumbs(null);
    setSaveError(null);
    setSaving(null);
    setConfirmDiscard(false);
    setAnnounce('');
    setTouched(false);
    setStatus({ kind: 'loading', message: request.kind === 'upload' ? 'Opening your photo…' : 'Loading the saved photo…' });
    (async () => {
      try {
        let p: EditorPhoto;
        if (request.kind === 'upload') {
          p = await preparePhotoFile(request.file, (step) => {
            if (live) setStatus({ kind: 'loading', message: step === 'decode' ? 'Opening your photo…' : 'Cutting out the background…' });
          });
        } else {
          if (!m.sourceUrl) throw new CastPhotoError('load');
          p = await loadSavedPhoto(m.sourceUrl, m.removeBackground, ctrl.signal);
        }
        if (!live) return;
        const rb = p.origin === 'upload' ? p.confident : m.removeBackground;
        const start = p.origin === 'upload' ? fitOf(p, rb) : m.crop;
        setPhoto(p);
        setRemoveBackground(rb);
        setCrop(start);
        setStartCrop(start);
        setThumbs(p.cutout ? { before: thumbnailUrl(p.original), after: thumbnailUrl(p.cutout) } : null);
        setStatus({ kind: 'ready' });
      } catch (err) {
        if (!live) return;
        setStatus({ kind: 'error', message: err instanceof CastPhotoError ? err.message : 'Something went wrong preparing that photo. Try another one.' });
      }
    })();
    return () => {
      live = false;
      ctrl.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nonce, retry]);

  // Cancel an upload still running if the dialog goes away.
  useEffect(() => () => saveAbort.current?.abort(), []);

  // Keyboard nudges, ± buttons and Auto-fit announce where the photo is now (drags stay quiet).
  useEffect(() => {
    if (!speakNext.current) return;
    speakNext.current = false;
    setAnnounce(cropSummary(crop));
  }, [crop]);

  const fresh = request !== null && loadedNonce === request.nonce;
  const photo = fresh ? loadedPhoto : null;
  const status: EditorStatus = fresh ? loadedStatus : { kind: 'loading', message: request?.kind === 'adjust' ? 'Loading the saved photo…' : 'Opening your photo…' };
  const source = photo ? sourceOf(photo, removeBackground) : null;
  const sourceCanvas = useMemo(() => {
    if (!source) return null;
    try {
      return imageCanvas(source);
    } catch {
      return null;
    }
  }, [source]);
  const shape = maskShapeFor(removeBackground);
  const previewUrl = useHeadPreview(sourceCanvas, source?.width ?? 0, source?.height ?? 0, crop, shape);
  // Placement hints (null = no head found to judge by).
  const hints = useMemo<FitHint[] | null>(() => {
    if (!photo || !source) return null;
    const lm = landmarksOf(photo, removeBackground);
    const found = fitHints(source, lm.method === 'default' ? null : lm, crop, shape);
    // Without head landmarks only the "empty head" check can judge the placement.
    return lm.method === 'default' ? (found.includes('empty') ? found : null) : found;
  }, [photo, source, removeBackground, crop, shape]);
  const emptyHead = !!hints?.includes('empty');
  const dirty = !!photo && (photo.origin === 'upload' || !sameCropish(crop, member?.crop ?? crop));

  // In-app navigation (links, the Back button) with an unsaved photo / position asks first, too.
  const blocker = useBlocker(({ currentLocation, nextLocation }) => open && dirty && currentLocation.pathname !== nextLocation.pathname);
  const leaving = useRef(false);

  // Leaving the page with an unsaved photo / position asks first.
  useEffect(() => {
    if (!open || !dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [open, dirty]);

  if (!open || !member) return null;

  const apply = (actions: CropAction[], speak = false) => {
    if (actions.length === 0) return;
    setTouched(true);
    if (speak) speakNext.current = true;
    setCrop((c) => applyCropActions(c, actions));
  };

  function requestClose() {
    if (saving) return;
    if (dirty) setConfirmDiscard(true);
    else onClose();
  }

  function toggleBackground(on: boolean) {
    setRemoveBackground(on);
    // Untouched placement follows the better fit for the new version; a hand-placed one stays.
    if (photo && !touched) {
      const fit = fitOf(photo, on);
      setCrop(fit);
      setStartCrop(fit);
    }
  }

  async function save() {
    if (!photo || !source || saving || !member || emptyHead) return;
    const finalCrop = roundCrop(crop);
    const check = validateCastMeta(photo.origin === 'upload' ? { crop: finalCrop, removeBackground } : { crop: finalCrop });
    if (!check.ok) {
      setSaveError(Object.values(check.errors)[0] ?? 'Some character settings are invalid');
      return;
    }
    setSaveError(null);
    setSaving({ progress: 0, label: 'Preparing…' });
    const ctrl = new AbortController();
    saveAbort.current = ctrl;
    try {
      await breathe();
      const head = await encodeHeadPng(source, finalCrop, shape);
      const sourceBlob = photo.origin === 'upload' ? await encodeSource(source, await loadMaxUploadBytes()) : undefined;
      setSaving({ progress: 0, label: 'Uploading…' });
      const saved = await uploadCastMember(
        member.slot,
        { meta: check.meta, head, source: sourceBlob },
        (f) => setSaving({ progress: f, label: f >= 1 ? 'Finishing…' : 'Uploading…' }),
        ctrl.signal,
      );
      setSaving(null);
      onSaved(saved);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setSaving(null);
      setSaveError(err instanceof CastPhotoError ? err.message : errorMessage(err));
    } finally {
      if (saveAbort.current === ctrl) saveAbort.current = null;
    }
  }

  const previewMember: CastMemberView = {
    slot: member.slot,
    name: member.name,
    costume: member.costume,
    headUrl: status.kind === 'ready' && previewUrl ? previewUrl : member.headUrl,
  };
  const ready = status.kind === 'ready' && !!photo;
  const savePct = saving ? Math.round(saving.progress * 100) : 0;

  return (
    <>
      <Dialog
        open
        onClose={requestClose}
        dismissible={!saving}
        size="lg"
        className="max-w-6xl!"
        title={`Adjust ${member.name || characterLabel(member.slot)}`}
        description="Line the face up with the guides: hairline on the hat brim, chin on the chin line. The preview updates as you go."
        footer={
          <>
            <FilePickButton
              label={photo?.origin === 'upload' ? 'Choose a different photo' : 'Upload a new photo'}
              disabled={!!saving}
              variant="ghost"
              className="sm:mr-auto"
              onPick={(file) => file && onPickFile(file)}
            />
            <Button variant="ghost" onClick={requestClose} disabled={!!saving}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => void save()}
              disabled={!ready || !dirty || emptyHead}
              loading={!!saving}
              loadingText={saving ? (saving.label === 'Uploading…' && savePct > 0 ? `Uploading… ${savePct}%` : saving.label) : undefined}
            >
              Save character
            </Button>
          </>
        }
      >
        <CastEditorBody
          member={previewMember}
          other={other}
          status={status}
          photo={photo}
          sourceCanvas={sourceCanvas}
          crop={crop}
          shape={shape}
          removeBackground={removeBackground}
          thumbs={thumbs}
          saving={saving}
          saveError={saveError}
          dirty={dirty}
          hints={hints}
          animated={animated}
          reducedMotion={reducedMotion}
          announce={announce}
          onAnimatedChange={setAnimated}
          onAction={apply}
          onRemoveBackgroundChange={toggleBackground}
          onAutoFit={() => photo && apply([{ type: 'set', crop: fitOf(photo, removeBackground) }], true)}
          onReset={() => {
            setCrop(startCrop);
            setTouched(false);
            setAnnounce(cropSummary(startCrop));
          }}
          onRetry={() => setRetry((n) => n + 1)}
          onPickFile={(file) => file && onPickFile(file)}
        />
      </Dialog>
      <ConfirmDialog
        open={confirmDiscard}
        title="Discard your changes?"
        message={photo?.origin === 'upload' ? 'The new photo won’t be saved. The character keeps its current look.' : 'The new position won’t be saved.'}
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        tone="danger"
        onConfirm={() => {
          setConfirmDiscard(false);
          onClose();
        }}
        onClose={() => setConfirmDiscard(false)}
      />
      <ConfirmDialog
        open={blocker.state === 'blocked'}
        title="Leave without saving?"
        message={photo?.origin === 'upload' ? 'The new photo won’t be saved. The character keeps its current look.' : 'The new position won’t be saved.'}
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        tone="danger"
        onConfirm={() => {
          leaving.current = true;
          blocker.proceed?.();
        }}
        onClose={() => {
          if (!leaving.current) blocker.reset?.();
          leaving.current = false;
        }}
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// Stateless body
// ---------------------------------------------------------------------------

export interface CastEditorBodyProps {
  /** The character as previewed (headUrl = the live preview once ready). */
  member: CastMemberView;
  other: CastMemberView | null;
  status: EditorStatus;
  photo: EditorPhoto | null;
  sourceCanvas: CanvasImageSource | null;
  crop: CastCrop;
  shape: HeadMaskShape;
  removeBackground: boolean;
  thumbs: { before: string; after: string } | null;
  saving: { progress: number; label: string } | null;
  saveError: string | null;
  dirty: boolean;
  /** Placement hints for the current crop; [] = looks good; null = can't judge (no head found). */
  hints?: FitHint[] | null;
  animated: boolean;
  /** The viewer prefers reduced motion: the previews stay still, so no Animate switch. */
  reducedMotion?: boolean;
  /** Polite screen-reader status (e.g. after a keyboard nudge or Auto-fit). */
  announce?: string;
  onAnimatedChange: (on: boolean) => void;
  onAction: (actions: CropAction[], speak?: boolean) => void;
  onRemoveBackgroundChange: (on: boolean) => void;
  onAutoFit: () => void;
  onReset: () => void;
  onRetry: () => void;
  onPickFile: (file: File | undefined) => void;
}

export function CastEditorBody(props: CastEditorBodyProps) {
  const { member, other, status, photo, sourceCanvas, crop, shape, removeBackground, thumbs, saving, saveError, dirty, hints = null, animated, reducedMotion = false, announce = '' } = props;
  const ids = useId();
  const hintId = `${ids}-hint`;
  const stageHeading = `${ids}-stage`;
  const previewHeading = `${ids}-preview`;
  const ready = status.kind === 'ready' && !!photo;
  const busy = !!saving;
  const source = photo ? (removeBackground && photo.cutout ? photo.cutout : photo.original) : null;
  const sleighCast = useMemo(() => {
    const list: CastMemberView[] = [member];
    if (other) list.push(other);
    return list.sort((a, b) => a.slot - b.slot);
  }, [member, other]);

  return (
    <div className="flex flex-col gap-5 pb-1" data-cast-editor={status.kind}>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
        {/* Placement */}
        <section aria-labelledby={stageHeading} className="flex min-w-0 flex-col gap-4">
          <h3 id={stageHeading} className="text-base font-bold">
            1. Place the face
          </h3>
          <div className="relative mx-auto w-full max-w-[30rem]">
            <CropStage
              source={ready ? sourceCanvas : null}
              srcWidth={source?.width ?? 1}
              srcHeight={source?.height ?? 1}
              crop={crop}
              shape={shape}
              onAction={(a, via) => props.onAction(a, via === 'keyboard')}
              label="Photo position: drag to move"
              describedBy={hintId}
              disabled={!ready || busy}
            />
            {status.kind !== 'ready' ? (
              <div className="absolute inset-0 grid place-items-center rounded-card bg-stage-950/75 p-6 text-center">
                {status.kind === 'loading' ? (
                  <p role="status" className="flex flex-col items-center gap-3 font-bold text-white">
                    <Spinner size={28} />
                    {status.message}
                  </p>
                ) : (
                  <div role="alert" className="flex max-w-xs flex-col items-center gap-3 text-white">
                    <IconAlert size={28} className="text-bad-bright" />
                    <p className="font-semibold">{status.message}</p>
                    <div className="on-light flex flex-wrap justify-center gap-2">
                      <FilePickButton label="Choose another photo" variant="primary" onPick={props.onPickFile} />
                      <Button variant="secondary" onClick={props.onRetry} icon={<IconRefresh size={18} />}>
                        Try again
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            ) : null}
          </div>
          <p id={hintId} className="text-sm text-ink-muted">
            Drag the photo to move it; pinch (or Ctrl + scroll) to zoom. With the photo selected, arrow keys nudge it — hold Shift for
            bigger steps — and <kbd className="font-sans font-semibold">[</kbd> <kbd className="font-sans font-semibold">]</kbd> straighten it.
            Keep the whole hair and chin inside the bright area.
          </p>
          <div aria-live="polite" data-cast-hints={ready && hints ? hints.join(' ') || 'ok' : undefined}>
            {ready && hints && hints.includes('empty') ? (
              <p className="flex items-start gap-2 rounded-control bg-bad-soft px-3.5 py-2.5 text-sm font-semibold text-bad">
                <IconAlert size={16} className="mt-0.5 shrink-0" />
                <span>{FIT_HINT_TEXT.empty}</span>
              </p>
            ) : ready && hints && hints.length > 0 ? (
              <ul className="flex flex-col gap-1.5 rounded-control bg-warn-soft px-3.5 py-2.5 text-sm text-ink">
                {hints.map((h) => (
                  <li key={h} className="flex items-start gap-2">
                    <IconInfo size={16} className="mt-0.5 shrink-0 text-warn" />
                    <span>
                      {FIT_HINT_TEXT[h]}
                      {h === 'hair' && shape === 'face' && photo?.cutout ? ' Or switch on “Remove plain background” to keep it.' : ''}
                    </span>
                  </li>
                ))}
              </ul>
            ) : ready && hints ? (
              <p className="flex items-center gap-1.5 text-sm font-semibold text-good">
                <IconCheck size={16} strokeWidth={3} className="shrink-0" />
                Looks good: hairline on the hat brim, chin on the chin line.
              </p>
            ) : null}
          </div>

          <fieldset disabled={!ready || busy} className="flex flex-col gap-3 disabled:opacity-60">
            <legend className="sr-only">Precise controls</legend>
            <CropRange
              label="Zoom"
              min={ZOOM_SLIDER.min}
              max={ZOOM_SLIDER.max}
              step={ZOOM_SLIDER.step}
              value={zoomToSlider(crop.zoom)}
              valueText={zoomText(crop.zoom)}
              onChange={(v) => props.onAction([{ type: 'zoom', zoom: sliderToZoom(v) }])}
              onMinus={(big) => props.onAction([{ type: 'zoomBy', factor: 1 / (big ? NUDGE.zoom ** 3 : NUDGE.zoom) }], true)}
              onPlus={(big) => props.onAction([{ type: 'zoomBy', factor: big ? NUDGE.zoom ** 3 : NUDGE.zoom }], true)}
              minusLabel="Zoom out"
              plusLabel="Zoom in"
            />
            <CropRange
              label="Straighten"
              min={CAST_CROP_LIMITS.rotation.min}
              max={CAST_CROP_LIMITS.rotation.max}
              step={0.5}
              value={crop.rotation}
              valueText={rotationText(crop.rotation)}
              onChange={(v) => props.onAction([{ type: 'rotate', rotation: v }])}
              onMinus={(big) => props.onAction([{ type: 'rotateBy', delta: -(big ? NUDGE.rotateBig : NUDGE.rotate) }], true)}
              onPlus={(big) => props.onAction([{ type: 'rotateBy', delta: big ? NUDGE.rotateBig : NUDGE.rotate }], true)}
              minusLabel="Rotate anticlockwise"
              plusLabel="Rotate clockwise"
            />
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
              <MovePad onMove={(dx, dy) => props.onAction([{ type: 'move', dx, dy }], true)} />
              <div className="flex flex-col gap-2">
                <Button variant="secondary" icon={<IconSparkle size={18} />} onClick={props.onAutoFit}>
                  Auto-fit
                </Button>
                <Button variant="ghost" icon={<IconRefresh size={18} />} onClick={props.onReset}>
                  Reset
                </Button>
              </div>
            </div>
          </fieldset>
        </section>

        {/* Preview + background */}
        <section aria-labelledby={previewHeading} className="flex min-w-0 flex-col gap-4">
          <div className="flex items-center justify-between gap-3">
            <h3 id={previewHeading} className="text-base font-bold">
              2. Check the preview
            </h3>
            {reducedMotion ? null : <Switch checked={animated} onChange={props.onAnimatedChange} label="Animate" labelPosition="end" />}
          </div>
          {reducedMotion ? <p className="-mt-2 text-sm text-ink-muted">{REDUCED_MOTION_NOTE}</p> : null}
          <div className="stage stage-bg relative grid min-h-[17rem] place-items-center overflow-hidden rounded-card p-3" data-cast-preview="">
            <CastCharacter member={member} pose="wave" size={230} animated={animated && !reducedMotion} />
          </div>
          <div className="stage stage-bg relative overflow-hidden rounded-card" data-cast-sleigh-preview="">
            <ChristmasCast cast={sleighCast} scene="sleigh" paused={!animated || reducedMotion} title={`${member.name || characterLabel(member.slot)} in the lobby sleigh (preview)`} className="h-auto w-full" />
            <span className="absolute left-3 top-2 rounded-full bg-stage-950/70 px-2.5 py-0.5 text-xs font-semibold text-stage-100">Lobby preview</span>
          </div>

          {photo?.origin === 'upload' ? (
            <BackgroundChoice
              confident={photo.confident}
              removeBackground={removeBackground}
              thumbs={thumbs}
              disabled={busy}
              onChange={props.onRemoveBackgroundChange}
            />
          ) : photo ? (
            <p className="rounded-control bg-paper px-3.5 py-3 text-sm text-ink-muted">
              {removeBackground ? 'The background of this photo was removed when it was uploaded.' : 'This photo keeps its own background.'} To
              change that, upload the photo again.
            </p>
          ) : null}
        </section>
      </div>

      {saveError ? (
        <p role="alert" className="flex items-start gap-2 rounded-control bg-bad-soft p-3 text-sm font-medium text-bad">
          <IconAlert size={18} className="mt-px shrink-0" />
          <span>{saveError}</span>
        </p>
      ) : null}
      {saving ? (
        <div className="flex flex-col gap-1.5">
          <div
            role="progressbar"
            aria-label="Saving the character"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(saving.progress * 100)}
            aria-valuetext={`${saving.label} ${Math.round(saving.progress * 100)}%`}
            className="h-2.5 overflow-hidden rounded-full bg-line"
          >
            <div className="h-full rounded-full bg-good transition-[width] duration-200" style={{ width: `${Math.max(4, Math.round(saving.progress * 100))}%` }} />
          </div>
          <p className="text-sm font-semibold text-ink-muted">{saving.label}</p>
        </div>
      ) : ready && !dirty ? (
        <p className="text-sm text-ink-muted">No changes yet — move or zoom the photo to adjust it.</p>
      ) : null}
      <p aria-live="polite" className="sr-only">
        {announce}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

interface CropRangeProps {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  valueText: string;
  onChange: (value: number) => void;
  onMinus: (big: boolean) => void;
  onPlus: (big: boolean) => void;
  minusLabel: string;
  plusLabel: string;
}

/** Labelled range input flanked by − / + buttons (Shift-click = bigger step). */
function CropRange({ label, min, max, step, value, valueText, onChange, onMinus, onPlus, minusLabel, plusLabel }: CropRangeProps) {
  const id = useId();
  return (
    <div className="flex flex-col">
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="text-sm font-semibold text-ink">
          {label}
        </label>
        <span aria-hidden="true" className="text-sm font-semibold tabular-nums text-ink-muted">
          {valueText}
        </span>
      </div>
      <div className="flex items-center gap-1.5">
        <IconButton label={minusLabel} icon={<IconMinus size={18} />} size="sm" onClick={(e) => onMinus(e.shiftKey)} />
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          aria-valuetext={valueText}
          onChange={(e) => onChange(Number(e.target.value))}
          className="h-11 min-w-0 flex-1 cursor-pointer accent-cobalt"
        />
        <IconButton label={plusLabel} icon={<IconPlus size={18} />} size="sm" onClick={(e) => onPlus(e.shiftKey)} />
      </div>
    </div>
  );
}

/** Four arrow buttons; click = small step (Shift = bigger), press and hold to keep moving. */
function MovePad({ onMove }: { onMove: (dx: number, dy: number) => void }) {
  const cell = (dir: 'up' | 'down' | 'left' | 'right', label: string, icon: ReactNode, className: string) => {
    const [ux, uy] = dir === 'up' ? [0, -1] : dir === 'down' ? [0, 1] : dir === 'left' ? [-1, 0] : [1, 0];
    return <HoldButton key={dir} label={label} icon={icon} className={className} onStep={(big) => onMove(ux * (big ? NUDGE.moveBig : NUDGE.button), uy * (big ? NUDGE.moveBig : NUDGE.button))} />;
  };
  return (
    <div role="group" aria-label="Move the photo" className="grid grid-cols-3 grid-rows-3 gap-1">
      {cell('up', 'Move photo up', <IconChevronUp size={20} />, 'col-start-2 row-start-1')}
      {cell('left', 'Move photo left', <IconChevronLeft size={20} />, 'col-start-1 row-start-2')}
      {cell('right', 'Move photo right', <IconChevronRight size={20} />, 'col-start-3 row-start-2')}
      {cell('down', 'Move photo down', <IconChevronDown size={20} />, 'col-start-2 row-start-3')}
    </div>
  );
}

function HoldButton({ label, icon, className, onStep }: { label: string; icon: ReactNode; className?: string; onStep: (big: boolean) => void }) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const repeated = useRef(false);
  const stepRef = useRef(onStep);
  stepRef.current = onStep;
  const stop = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => stop, []);
  function start(e: ReactPointerEvent<HTMLButtonElement>) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    repeated.current = false;
    const big = e.shiftKey;
    stop();
    const tick = () => {
      repeated.current = true;
      stepRef.current(big);
      timer.current = setTimeout(tick, 70);
    };
    timer.current = setTimeout(tick, 380);
  }
  return (
    <IconButton
      label={label}
      icon={icon}
      variant="secondary"
      size="sm"
      className={className}
      onPointerDown={start}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onClick={(e) => {
        // A press-and-hold already moved it; the click that ends the hold doesn't add a step.
        if (repeated.current) {
          repeated.current = false;
          return;
        }
        onStep(e.shiftKey);
      }}
    />
  );
}

interface BackgroundChoiceProps {
  confident: boolean;
  removeBackground: boolean;
  thumbs: { before: string; after: string } | null;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}

/** "Remove plain background" switch with before / after thumbnails (new photos only). */
export function BackgroundChoice({ confident, removeBackground, thumbs, disabled, onChange }: BackgroundChoiceProps) {
  return (
    <div className="flex flex-col gap-3 rounded-card border border-line bg-surface p-4" data-cast-background={removeBackground ? 'removed' : 'kept'}>
      <Switch
        checked={removeBackground}
        onChange={onChange}
        disabled={disabled}
        label="Remove plain background"
        description={
          confident
            ? 'A plain background was found and cut away, so the face blends into the costume.'
            : 'This background doesn’t look plain, so it’s kept for now. A photo against a plain wall works best.'
        }
      />
      {thumbs ? (
        <div className="grid grid-cols-2 gap-3">
          <Thumb src={thumbs.before} caption="Before" active={!removeBackground} />
          <Thumb src={thumbs.after} caption="Background removed" active={removeBackground} />
        </div>
      ) : null}
    </div>
  );
}

function Thumb({ src, caption, active }: { src: string; caption: string; active: boolean }) {
  return (
    <figure className="flex flex-col gap-1.5">
      <div
        className={cx(
          'grid aspect-[4/5] place-items-center overflow-hidden rounded-control p-1 ring-2 transition-shadow',
          active ? 'ring-good' : 'ring-transparent opacity-80',
        )}
        style={{
          backgroundColor: '#ffffff',
          backgroundImage: 'repeating-conic-gradient(#d9dbe6 0 25%, transparent 0 50%)',
          backgroundSize: '16px 16px',
        }}
      >
        <img src={src} alt="" className="max-h-full max-w-full object-contain" />
      </div>
      <figcaption className={cx('text-center text-xs font-semibold', active ? 'text-good' : 'text-ink-muted')}>
        {caption}
        {active ? <span className="sr-only"> (in use)</span> : null}
      </figcaption>
    </figure>
  );
}

/** A Button-looking label around a hidden file input (picking the same file again still fires). */
export function FilePickButton({
  label,
  onPick,
  disabled,
  variant = 'secondary',
  className,
  describedBy,
}: {
  label: string;
  onPick: (file: File | undefined) => void;
  disabled?: boolean;
  variant?: 'primary' | 'secondary' | 'ghost';
  className?: string;
  describedBy?: string;
}) {
  return (
    <label
      className={cx(
        buttonClasses({ variant, size: 'md' }),
        'cursor-pointer has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-cobalt',
        disabled && 'pointer-events-none opacity-55',
        className,
      )}
    >
      <input
        type="file"
        accept="image/*"
        className="sr-only"
        disabled={disabled}
        aria-describedby={describedBy}
        onChange={(e: ChangeEvent<HTMLInputElement>) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          onPick(file);
        }}
      />
      <IconImage size={18} />
      {label}
    </label>
  );
}

