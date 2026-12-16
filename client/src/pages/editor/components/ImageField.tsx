/**
 * ImageField — upload / replace / remove an image for a question or an answer option.
 *
 *  - Click "Choose image" (a real file input, keyboard reachable) or drag & drop a file.
 *  - Shows upload progress with an instant local preview, then the stored image.
 *  - Whenever an image is set, an alt-text field is shown with a nudge while it is empty.
 *
 * Callbacks receive values only (never closures over stale content): the parent applies
 * them with functional updates, so a slow upload lands on the latest draft.
 * Uploads are reported to the sync engine (UploadTrackerContext) so leaving mid-upload is
 * guarded, and the size limit is the server's MAX_UPLOAD_BYTES (GET /api/config).
 */
import { useContext, useEffect, useId, useRef, useState, type DragEvent } from 'react';
import { ALLOWED_IMAGE_MIME, LIMITS, mediaUrl } from '../../../../../shared/constants.ts';
import { uploadImage, errorMessage } from '../../../lib/api.ts';
import { buttonClasses, cx, IconAlert, IconButton, IconImage, IconRefresh, IconTrash, IconX, TextField } from '../../../ui/index.ts';
import { formatMegabytes, imageFileProblem } from '../editorModel.ts';
import { loadMaxUploadBytes, UploadTrackerContext, useMaxUploadBytes } from '../uploads.ts';
import { IconFrame } from './ImageDisplayDialog.tsx';

export interface ImageFieldProps {
  quizId: string;
  imageKey: string | null;
  imageAlt: string;
  onImage: (key: string | null) => void;
  onAlt: (alt: string) => void;
  /** Visible group label, e.g. "Question image" or "Image for answer B". */
  label: string;
  /** 'full' for the question image, 'compact' inside an answer row. */
  variant?: 'full' | 'compact';
  disabled?: boolean;
  /** id for the alt-text input (lets publish issues jump here). */
  altInputId?: string;
  /** 'full' only: shows an "Adjust image" button (framing on the big screen / phones) while an image is set. */
  onAdjust?: () => void;
  /** 'full' only: one-line summary of the current framing, shown next to the button. */
  adjustSummary?: string | null;
}

type Upload = { status: 'idle' } | { status: 'uploading'; progress: number; previewUrl: string } | { status: 'error'; message: string; file: File };

const ACCEPT = ALLOWED_IMAGE_MIME.join(',');

export function ImageField({ quizId, imageKey, imageAlt, onImage, onAlt, label, variant = 'full', disabled, altInputId, onAdjust, adjustSummary }: ImageFieldProps) {
  const [upload, setUpload] = useState<Upload>({ status: 'idle' });
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const groupId = useId();
  const compact = variant === 'compact';
  const url = mediaUrl(imageKey);
  const maxBytes = useMaxUploadBytes();
  const trackUpload = useContext(UploadTrackerContext);
  const sizeHint = `PNG, JPEG, GIF or WebP, up to ${formatMegabytes(maxBytes)}.`;

  // Latest callbacks, so an upload that finishes after a re-render reports to the current parent.
  const onImageRef = useRef(onImage);
  onImageRef.current = onImage;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Release the object URL used for the instant preview once that upload is over
  // (keyed on the URL, not the state object, which changes on every progress tick).
  const previewUrl = upload.status === 'uploading' ? upload.previewUrl : null;
  useEffect(() => {
    if (!previewUrl) return;
    return () => URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  async function start(file: File) {
    // Check against the server's limit (the request is cached, and only slow on the very first upload).
    const problem = imageFileProblem(file, await loadMaxUploadBytes());
    if (problem) {
      if (mounted.current) setUpload({ status: 'error', message: problem, file });
      return;
    }
    setUpload({ status: 'uploading', progress: 0, previewUrl: URL.createObjectURL(file) });
    // Counts as unsaved work until the key is applied below (a late result is saved even after leaving).
    const finished = trackUpload?.();
    try {
      const result = await uploadImage(quizId, file, (fraction) => {
        if (mounted.current) setUpload((u) => (u.status === 'uploading' ? { ...u, progress: fraction } : u));
      });
      onImageRef.current(result.key);
      if (mounted.current) setUpload({ status: 'idle' });
    } catch (err) {
      if (mounted.current) setUpload({ status: 'error', message: errorMessage(err), file });
    } finally {
      finished?.();
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  function onPick(files: FileList | null) {
    const file = files?.[0];
    if (file) void start(file);
  }

  const dropHandlers = disabled
    ? {}
    : {
        onDragEnter: (e: DragEvent) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          setDragging(true);
        },
        onDragOver: (e: DragEvent) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        },
        onDragLeave: (e: DragEvent) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          setDragging(false);
        },
        onDrop: (e: DragEvent) => {
          e.preventDefault();
          setDragging(false);
          onPick(e.dataTransfer.files);
        },
      };

  const uploading = upload.status === 'uploading';
  const pct = uploading ? Math.round(upload.progress * 100) : 0;

  const fileButton = (text: string, variant: 'secondary' | 'ghost' = 'secondary') => (
    <label
      className={cx(
        buttonClasses({ variant, size: 'sm' }),
        'cursor-pointer has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-cobalt',
        (disabled || uploading) && 'pointer-events-none opacity-55',
      )}
    >
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT}
        className="sr-only"
        disabled={disabled || uploading}
        onChange={(e) => onPick(e.target.files)}
        aria-describedby={`${groupId}-help`}
      />
      <IconImage size={16} />
      {text}
    </label>
  );

  const progress = uploading ? (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
      <div
        role="progressbar"
        aria-label={`Uploading ${label.toLowerCase()}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="h-2 overflow-hidden rounded-full bg-stage-100"
      >
        <div className="h-full rounded-full bg-cobalt transition-[width] duration-150" style={{ width: `${Math.max(4, pct)}%` }} />
      </div>
      <span className="text-xs font-medium text-ink-muted">Uploading… {pct}%</span>
    </div>
  ) : null;

  const errorRow =
    upload.status === 'error' ? (
      <div role="alert" className="flex flex-wrap items-center gap-2 rounded-control bg-bad-soft px-3 py-2 text-sm font-medium text-bad">
        <IconAlert size={16} className="shrink-0" />
        <span className="min-w-0 flex-1">{upload.message}</span>
        {imageFileProblem(upload.file, maxBytes) === null ? (
          <button type="button" className="inline-flex min-h-10 items-center gap-1 font-semibold underline underline-offset-2" onClick={() => void start(upload.file)}>
            <IconRefresh size={14} /> Try again
          </button>
        ) : null}
        <IconButton label="Dismiss" icon={<IconX size={16} />} size="sm" onClick={() => setUpload({ status: 'idle' })} className="-my-1" />
      </div>
    ) : null;

  const altField = url ? (
    <TextField
      id={altInputId}
      label={compact ? `Alt text for ${label.toLowerCase()}` : 'Image description (alt text)'}
      hideLabel={compact}
      placeholder={compact ? 'Describe the image' : 'e.g. A red double-decker bus on a bridge'}
      value={imageAlt}
      maxLength={LIMITS.imageAlt}
      disabled={disabled}
      onChange={(e) => onAlt(e.target.value)}
      hint={
        imageAlt.trim() ? (compact ? undefined : 'Read aloud by screen readers.') : (
          <span className="inline-flex items-start gap-1.5 font-medium text-warn">
            <IconAlert size={14} className="mt-0.5 shrink-0" />
            Add a short description so everyone gets the same information.
          </span>
        )
      }
    />
  ) : null;

  // -------------------------------------------------------------------------
  // Compact (answer option)
  // -------------------------------------------------------------------------
  if (compact) {
    return (
      <div role="group" aria-label={label} className={cx('flex flex-col gap-2 rounded-control', dragging && 'outline-3 outline-dashed outline-info')} {...dropHandlers}>
        <p id={`${groupId}-help`} className="sr-only">
          {sizeHint} You can also drop an image here.
        </p>
        {url || uploading ? (
          <div className="flex items-start gap-3">
            <img
              src={uploading ? upload.previewUrl : (url ?? undefined)}
              alt=""
              className={cx('h-14 w-14 shrink-0 rounded-lg border border-line object-cover', uploading && 'opacity-60')}
            />
            {uploading ? progress : <div className="min-w-0 flex-1">{altField}</div>}
            {!uploading ? (
              <div className="flex shrink-0 items-center">
                {fileButton('Replace', 'ghost')}
                <IconButton label={`Remove ${label.toLowerCase()}`} icon={<IconTrash size={18} />} size="sm" onClick={() => onImage(null)} disabled={disabled} />
              </div>
            ) : null}
          </div>
        ) : (
          <div>{fileButton('Add image', 'ghost')}</div>
        )}
        {errorRow}
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // Full (question image)
  // -------------------------------------------------------------------------
  return (
    <div role="group" aria-labelledby={`${groupId}-label`} className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <span id={`${groupId}-label`} className="text-sm font-semibold text-ink">
          {label}
          <span className="ml-1.5 font-normal text-ink-subtle">Optional</span>
        </span>
      </div>
      <div
        {...dropHandlers}
        className={cx(
          'relative flex flex-col gap-3 rounded-card border-2 p-4 transition-colors',
          url || uploading ? 'border-line bg-surface' : 'border-dashed border-line-strong bg-paper',
          dragging && 'border-info bg-info-soft',
        )}
      >
        {url || uploading ? (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
            <img
              src={uploading ? upload.previewUrl : (url ?? undefined)}
              alt={uploading ? '' : imageAlt}
              className={cx('max-h-48 w-full rounded-control border border-line bg-paper object-contain sm:w-64', uploading && 'opacity-60')}
            />
            <div className="flex min-w-0 flex-1 flex-col gap-3">
              {uploading ? (
                progress
              ) : (
                <>
                  <div className="flex flex-wrap gap-2">
                    {onAdjust ? (
                      <button
                        type="button"
                        className={buttonClasses({ variant: 'secondary', size: 'sm' })}
                        onClick={onAdjust}
                        disabled={disabled}
                        aria-describedby={adjustSummary ? `${groupId}-framing` : undefined}
                      >
                        <IconFrame size={16} />
                        Adjust image
                      </button>
                    ) : null}
                    {fileButton('Replace image')}
                    <button
                      type="button"
                      className={buttonClasses({ variant: 'ghost', size: 'sm' })}
                      onClick={() => onImage(null)}
                      disabled={disabled}
                    >
                      <IconTrash size={16} />
                      Remove
                    </button>
                  </div>
                  {onAdjust && adjustSummary ? (
                    <p id={`${groupId}-framing`} className="-mt-1 text-xs text-ink-muted">
                      {adjustSummary}
                    </p>
                  ) : null}
                  {altField}
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 py-3 text-center">
            <IconImage size={28} className="text-ink-subtle" />
            <p className="text-[0.9375rem] font-medium text-ink">{dragging ? 'Drop to upload' : 'Drag an image here, or'}</p>
            {fileButton('Choose image')}
          </div>
        )}
        <p id={`${groupId}-help`} className={cx('text-xs text-ink-subtle', (url || uploading) && 'sr-only')}>
          {sizeHint} Shown on the big screen with the question.
        </p>
      </div>
      {errorRow}
    </div>
  );
}
