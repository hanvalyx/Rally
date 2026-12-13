/**
 * Object storage abstraction. MVP: local disk under UPLOAD_DIR.
 * Swap in an S3-compatible implementation (same interface) for multi-instance deployments.
 */
import fs from 'node:fs';
import path from 'node:path';
import { MEDIA_KEY_RE } from '../../shared/constants.ts';

export interface MediaStorage {
  put(key: string, data: Buffer): Promise<void>;
  /** Absolute file path for streaming, or null when missing. Local-disk only. */
  resolve(key: string): string | null;
  copy(fromKey: string, toKey: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export function createLocalStorage(dir: string): MediaStorage {
  fs.mkdirSync(dir, { recursive: true });
  const fileFor = (key: string) => {
    if (!MEDIA_KEY_RE.test(key)) throw new Error('Invalid media key');
    return path.join(dir, key);
  };
  return {
    async put(key, data) {
      await fs.promises.writeFile(fileFor(key), data, { flag: 'wx' });
    },
    resolve(key) {
      if (!MEDIA_KEY_RE.test(key)) return null;
      const p = fileFor(key);
      return fs.existsSync(p) ? p : null;
    },
    async copy(fromKey, toKey) {
      await fs.promises.copyFile(fileFor(fromKey), fileFor(toKey), fs.constants.COPYFILE_EXCL);
    },
    async delete(key) {
      await fs.promises.rm(fileFor(key), { force: true });
    },
  };
}
