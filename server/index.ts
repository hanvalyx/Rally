import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from './app.ts';
import { logger } from './lib/log.ts';
import { bootstrapOwner } from './db/seed.ts';

// Last resort: a bug that escapes every handler is logged as structured JSON, then the process
// exits non-zero so the supervisor restarts it in a known-good state. Never swallow it: the
// in-memory game state could be inconsistent after an unexpected throw.
function fatal(kind: string, err: unknown): never {
  try {
    logger.error(kind, { err: err instanceof Error ? err.stack : String(err) });
  } finally {
    process.exit(1);
  }
}
process.on('uncaughtException', (err) => fatal('uncaught exception', err));
process.on('unhandledRejection', (reason) => fatal('unhandled promise rejection', reason));

const running = createApp();
await maybeBootstrapOwner();
const port = await running.listen();

const lan = Object.values(os.networkInterfaces())
  .flat()
  .filter((i): i is os.NetworkInterfaceInfo => !!i && i.family === 'IPv4' && !i.internal)
  .map((i) => `http://${i.address}:${port}`);

logger.info('Rally server listening', { port, local: `http://localhost:${port}`, lan });
logClientBuild(running.ctx.config.clientDistDir);

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  logger.info('shutting down', { signal });
  await running.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

/**
 * BOOTSTRAP_OWNER_EMAIL + BOOTSTRAP_OWNER_PASSWORD (+ optional BOOTSTRAP_OWNER_NAME): on a database
 * with no accounts yet, create that owner and the published demo quiz (see bootstrapOwner()).
 * Failures are logged, never fatal: the server still starts and sign-up still works.
 */
async function maybeBootstrapOwner(): Promise<void> {
  const email = process.env.BOOTSTRAP_OWNER_EMAIL?.trim();
  const password = process.env.BOOTSTRAP_OWNER_PASSWORD;
  if (!email || !password) return;
  try {
    const result = await bootstrapOwner(running.ctx.db, running.ctx.storage, {
      email,
      password,
      displayName: process.env.BOOTSTRAP_OWNER_NAME,
    });
    if (result.created) logger.info('bootstrap: created the owner account and the published demo quiz on an empty database');
  } catch (err) {
    logger.error('bootstrap failed (check BOOTSTRAP_OWNER_EMAIL / BOOTSTRAP_OWNER_PASSWORD: valid email, password of 8+ characters)', {
      err: err instanceof Error ? err.message.slice(0, 500) : String(err),
    });
  }
}

/** Say which client build is served (and when it was built) so a stale or missing build is obvious. */
function logClientBuild(distDir: string): void {
  const indexHtml = path.join(distDir, 'index.html');
  if (!fs.existsSync(indexHtml)) {
    logger.warn('client build not found: only the API is served; run `npm run build` first', { dir: distDir });
    return;
  }
  const builtAt = fs.statSync(indexHtml).mtimeMs;
  logger.info('serving client build', { dir: distDir, builtAt: new Date(builtAt).toISOString() });
  const sourceDir = path.resolve(process.cwd(), 'client');
  const newestSource = newestMtime(sourceDir);
  if (newestSource > builtAt) {
    logger.warn('client build is older than the client sources; run `npm run build` to update it', {
      dir: distDir,
      builtAt: new Date(builtAt).toISOString(),
      sourcesChangedAt: new Date(newestSource).toISOString(),
    });
  }
}

/** Newest file modification time under `dir` (0 when it does not exist, e.g. a pruned deploy). */
function newestMtime(dir: string): number {
  let newest = 0;
  try {
    for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      newest = Math.max(newest, fs.statSync(path.join(entry.parentPath, entry.name)).mtimeMs);
    }
  } catch {
    /* unreadable or missing source tree: nothing to compare against */
  }
  return newest;
}
