/**
 * Boots a real Rally server in-process (createApp) on a throw-away temp database and upload
 * directory, listening on an ephemeral port. Used by `npm run demo` and `npm run loadtest`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp, type RunningApp } from '../../server/app.ts';
import type { AppConfig } from '../../server/config.ts';

export interface LocalServer {
  app: RunningApp;
  port: number;
  baseUrl: string;
  tmpDir: string;
  close(): Promise<void>;
}

export async function startLocalServer(overrides: Partial<AppConfig> = {}): Promise<LocalServer> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rally-script-'));
  const app = createApp({
    databasePath: path.join(tmpDir, 'rally.db'),
    uploadDir: path.join(tmpDir, 'uploads'),
    clientDistDir: path.join(tmpDir, 'no-client'), // API only; never serve a stale build
    publicUrl: '',
    logRequests: false,
    port: 0,
    ...overrides,
  });
  let port: number;
  try {
    port = await app.listen(0);
  } catch (err) {
    await app.close().catch(() => undefined);
    throw err;
  }
  let closed = false;
  return {
    app,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    tmpDir,
    async close() {
      if (closed) return;
      closed = true;
      await app.close();
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        /* Windows can hold the WAL file for a moment; the OS temp dir is cleaned eventually */
      }
    },
  };
}
