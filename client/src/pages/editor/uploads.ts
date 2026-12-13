/**
 * Image-upload plumbing shared by the editor page and ImageField.
 *  - UploadTrackerContext: ImageField reports each upload to QuizSyncEngine.beginUpload, so leaving
 *    the page mid-upload is guarded and a result that lands after leaving is still saved.
 *  - useMaxUploadBytes(): the server's MAX_UPLOAD_BYTES from GET /api/config (fetched once per page
 *    load), so raising the setting raises the client-side check too. Falls back to 5 MB.
 */
import { createContext, useEffect, useState } from 'react';
import type { PublicConfig } from '../../../../shared/types.ts';
import { apiGet } from '../../lib/api.ts';
import { DEFAULT_MAX_IMAGE_BYTES } from './editorModel.ts';

/** Starts tracking an upload; call the returned function once its result was applied (or it failed). */
export type UploadTracker = () => () => void;

export const UploadTrackerContext = createContext<UploadTracker | null>(null);

let cachedMax: number | null = null;
let loading: Promise<number> | null = null;

/** The server's upload limit in bytes (cached; a failed request falls back to 5 MB and is retried later). */
export function loadMaxUploadBytes(): Promise<number> {
  if (cachedMax !== null) return Promise.resolve(cachedMax);
  loading ??= apiGet<PublicConfig>('/api/config').then(
    (config) => {
      const n = config?.maxUploadBytes;
      cachedMax = typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_IMAGE_BYTES;
      return cachedMax;
    },
    () => {
      loading = null;
      return DEFAULT_MAX_IMAGE_BYTES;
    },
  );
  return loading;
}

export function useMaxUploadBytes(): number {
  const [max, setMax] = useState(cachedMax ?? DEFAULT_MAX_IMAGE_BYTES);
  useEffect(() => {
    let live = true;
    void loadMaxUploadBytes().then((n) => {
      if (live) setMax(n);
    });
    return () => {
      live = false;
    };
  }, []);
  return max;
}
