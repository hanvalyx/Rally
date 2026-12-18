/**
 * Christmas cast API client (server/cast/routes.ts, docs/ARCHITECTURE.md §5 "Christmas cast").
 *
 *   GET    /api/cast         → { cast: CastMemberEditable[] }   (both slots)
 *   PUT    /api/cast/:slot   multipart: meta (JSON text), source (processed photo), head (512 px PNG)
 *                            — or a JSON body with meta only (name / costume changes)
 *   DELETE /api/cast/:slot   → { member } back to the cartoon defaults (files deleted)
 *
 * The multipart PUT goes through XMLHttpRequest for upload progress. Every successful write makes the
 * server push the new cast to this host's open lobbies.
 */
import type { CastMemberEditable, CastSlot } from '../../../../shared/cast.ts';
import type { ApiErrorBody, PublicConfig } from '../../../../shared/types.ts';
import { ApiError, apiDelete, apiGet, apiPut } from '../../lib/api.ts';
import type { CastMeta } from './cropModel.ts';

export async function fetchCast(): Promise<CastMemberEditable[]> {
  const res = await apiGet<{ cast: CastMemberEditable[] }>('/api/cast');
  return [...res.cast].sort((a, b) => a.slot - b.slot);
}

/** Name / costume only (no files). */
export async function saveCastMeta(slot: CastSlot, meta: CastMeta): Promise<CastMemberEditable> {
  const res = await apiPut<{ member: CastMemberEditable }>(`/api/cast/${slot}`, meta);
  return res.member;
}

export async function resetCastMember(slot: CastSlot): Promise<CastMemberEditable> {
  const res = await apiDelete<{ member: CastMemberEditable }>(`/api/cast/${slot}`);
  return res.member;
}

export interface CastUpload {
  meta: CastMeta;
  /** The processed photo (kept so the crop can be re-edited). */
  source?: Blob;
  /** The rendered head PNG; required with a new source or a changed crop. */
  head?: Blob;
}

/** The multipart body, `meta` first. Exported for tests. */
export function castFormData(upload: CastUpload): FormData {
  const form = new FormData();
  form.append('meta', JSON.stringify(upload.meta));
  if (upload.source) form.append('source', upload.source, upload.source.type === 'image/jpeg' ? 'source.jpg' : 'source.png');
  if (upload.head) form.append('head', upload.head, 'head.png');
  return form;
}

/** PUT a photo / head / meta with upload progress (0..1). Rejects with ApiError (message safe to show). */
export function uploadCastMember(
  slot: CastSlot,
  upload: CastUpload,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<CastMemberEditable> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', `/api/cast/${slot}`);
    xhr.withCredentials = true;
    xhr.setRequestHeader('X-Requested-With', 'rally');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total);
    };
    xhr.onerror = () => reject(new ApiError(0, 'network', 'Saving failed — check your connection and try again'));
    xhr.onabort = () => reject(new ApiError(0, 'aborted', 'Saving was cancelled'));
    xhr.onload = () => {
      let data: unknown;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        data = undefined;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        const member = (data as { member?: CastMemberEditable } | undefined)?.member;
        if (member) resolve(member);
        else reject(new ApiError(xhr.status, 'bad_response', 'Unexpected answer from the server — try again'));
        return;
      }
      const err = (data as ApiErrorBody | undefined)?.error;
      const fallback =
        xhr.status === 413 ? 'This photo is too large to upload. Try a smaller one.' : `Saving failed (${xhr.status}) — try again`;
      reject(new ApiError(xhr.status, err?.code ?? 'upload_failed', err?.message ?? fallback, err?.details));
    };
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(castFormData(upload));
  });
}

/** Upload limit used until GET /api/config answers (the server's default MAX_UPLOAD_BYTES). */
export const DEFAULT_MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
let maxUpload: Promise<number> | null = null;

/** The server's MAX_UPLOAD_BYTES (fetched once; a failed request falls back to 5 MB and is retried later). */
export function loadMaxUploadBytes(): Promise<number> {
  maxUpload ??= apiGet<PublicConfig>('/api/config').then(
    (config) => {
      const n = config?.maxUploadBytes;
      return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_UPLOAD_BYTES;
    },
    () => {
      maxUpload = null;
      return DEFAULT_MAX_UPLOAD_BYTES;
    },
  );
  return maxUpload;
}
