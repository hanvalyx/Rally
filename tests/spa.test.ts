/**
 * Production static serving: app routes fall back to index.html, but missing build files
 * (old lazy chunks after a redeploy) must 404 so the client can detect them and reload.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestServer, type TestServer } from './helpers.ts';

let srv: TestServer;
let distDir: string;

beforeAll(async () => {
  distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rally-dist-'));
  fs.mkdirSync(path.join(distDir, 'assets'));
  fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><title>Rally</title><div id="root"></div>');
  fs.writeFileSync(path.join(distDir, 'assets', 'app-abc123.js'), 'console.log(1)');
  srv = await startTestServer({ clientDistDir: distDir });
});

afterAll(async () => {
  await srv.close();
  try {
    fs.rmSync(distDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

describe('SPA fallback', () => {
  it.each(['/', '/join/123456', '/quiz/0b6f8a52-1c1e-4f7e-9d0a-2b3c4d5e6f70/edit', '/invite/AbC_dEf-123', '/results/abc'])(
    'serves index.html for the app route %s',
    async (p) => {
      const res = await fetch(srv.baseUrl + p);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/text\/html/);
      expect(await res.text()).toContain('<div id="root">');
    },
  );

  it('serves existing build files', async () => {
    const res = await fetch(srv.baseUrl + '/assets/app-abc123.js');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/javascript/);
  });

  it.each(['/assets/app-old999.js', '/assets/nested/missing.css', '/missing-chunk.js', '/robots.txt'])(
    'returns 404 (not index.html) for the missing file %s',
    async (p) => {
      const res = await fetch(srv.baseUrl + p);
      expect(res.status).toBe(404);
      expect(await res.text()).not.toContain('<div id="root">');
    },
  );

  it('keeps unknown API routes as JSON 404s', async () => {
    const res = await fetch(srv.baseUrl + '/api/nope');
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe('not_found');
  });
});
