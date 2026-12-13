/**
 * Private deployments: SIGNUP_CODE gates account creation; hosting platforms' public URLs
 * are picked up automatically for join links / QR codes and secure cookies.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../server/config.ts';
import { ApiClient, startTestServer, type TestServer } from './helpers.ts';

describe('sign-up code (SIGNUP_CODE)', () => {
  let srv: TestServer;
  beforeAll(async () => {
    srv = await startTestServer({ signupCode: 'team-rally-2026' });
  });
  afterAll(() => srv.close());

  it('advertises that a code is required', async () => {
    const res = await new ApiClient(srv.baseUrl).get('/api/config');
    expect(res.body.signupCodeRequired).toBe(true);
  });

  it.each([
    ['missing', undefined],
    ['wrong', 'guess-123'],
    ['empty', ''],
  ])('rejects a %s code with 403 signup_code_invalid and creates no account', async (_label, code) => {
    const c = new ApiClient(srv.baseUrl);
    const body: Record<string, string> = { email: `x-${_label}@test.dev`, password: 'password123', displayName: 'X' };
    if (code !== undefined) body.signupCode = code;
    const res = await c.post('/api/auth/register', body);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('signup_code_invalid');
    expect(c.cookie).toBe('');
    const row = srv.app.ctx.db.prepare('SELECT 1 FROM users WHERE email = ?').get(body.email);
    expect(row).toBeUndefined();
  });

  it('checks the code before revealing whether an email is taken', async () => {
    const owner = new ApiClient(srv.baseUrl);
    expect((await owner.post('/api/auth/register', { email: 'taken@test.dev', password: 'password123', displayName: 'T', signupCode: 'team-rally-2026' })).status).toBe(201);
    const stranger = new ApiClient(srv.baseUrl);
    const res = await stranger.post('/api/auth/register', { email: 'taken@test.dev', password: 'password123', displayName: 'T' });
    expect(res.status).toBe(403); // not 409 email_taken
  });

  it('accepts the right code (surrounding spaces ignored) and signs the user in', async () => {
    const c = new ApiClient(srv.baseUrl);
    const res = await c.post('/api/auth/register', { email: 'ok@test.dev', password: 'password123', displayName: 'Ok', signupCode: '  team-rally-2026 ' });
    expect(res.status).toBe(201);
    expect((await c.get('/api/auth/me')).body.user.email).toBe('ok@test.dev');
  });

  it('ignores case and repeated spaces (phone keyboards auto-capitalise)', async () => {
    const c = new ApiClient(srv.baseUrl);
    const res = await c.post('/api/auth/register', { email: 'phone@test.dev', password: 'password123', displayName: 'P', signupCode: 'Team-Rally-2026' });
    expect(res.status).toBe(201);
  });

  it('never requires the code to sign in', async () => {
    const c = new ApiClient(srv.baseUrl);
    expect((await c.login('ok@test.dev')).status).toBe(200);
  });
});

describe('open sign-up (no SIGNUP_CODE)', () => {
  let srv: TestServer;
  beforeAll(async () => {
    srv = await startTestServer();
  });
  afterAll(() => srv.close());

  it('does not require or check a code', async () => {
    const c = new ApiClient(srv.baseUrl);
    expect((await c.get('/api/config')).body.signupCodeRequired).toBe(false);
    expect((await c.register('open@test.dev')).status).toBe(201);
    expect((await new ApiClient(srv.baseUrl).post('/api/auth/register', { email: 'open2@test.dev', password: 'password123', displayName: 'O', signupCode: 'anything' })).status).toBe(201);
  });
});

describe('public URL detection', () => {
  const KEYS = ['PUBLIC_URL', 'RENDER_EXTERNAL_URL', 'RAILWAY_PUBLIC_DOMAIN', 'COOKIE_SECURE', 'SIGNUP_CODE'] as const;
  const saved: Record<string, string | undefined> = {};
  beforeAll(() => KEYS.forEach((k) => (saved[k] = process.env[k])));
  afterEach(() =>
    KEYS.forEach((k) => {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }),
  );
  const clear = () => KEYS.forEach((k) => delete process.env[k]);

  it('uses Render’s RENDER_EXTERNAL_URL and turns on secure cookies', () => {
    clear();
    process.env.RENDER_EXTERNAL_URL = 'https://rally-abc.onrender.com/';
    const cfg = loadConfig();
    expect(cfg.publicUrl).toBe('https://rally-abc.onrender.com');
    expect(cfg.cookieSecure).toBe(true);
  });

  it('uses Railway’s RAILWAY_PUBLIC_DOMAIN', () => {
    clear();
    process.env.RAILWAY_PUBLIC_DOMAIN = 'rally-production.up.railway.app';
    expect(loadConfig().publicUrl).toBe('https://rally-production.up.railway.app');
  });

  it('lets PUBLIC_URL override platform URLs, and COOKIE_SECURE override the default', () => {
    clear();
    process.env.RENDER_EXTERNAL_URL = 'https://rally-abc.onrender.com';
    process.env.PUBLIC_URL = 'https://quiz.example.com';
    process.env.COOKIE_SECURE = 'false';
    const cfg = loadConfig();
    expect(cfg.publicUrl).toBe('https://quiz.example.com');
    expect(cfg.cookieSecure).toBe(false);
  });

  it('stays empty (derive from each request) on a laptop', () => {
    clear();
    const cfg = loadConfig();
    expect(cfg.publicUrl).toBe('');
    expect(cfg.cookieSecure).toBe(false);
    expect(cfg.signupCode).toBe('');
  });

  it('reads and trims SIGNUP_CODE', () => {
    clear();
    process.env.SIGNUP_CODE = '  secret-code \n';
    expect(loadConfig().signupCode).toBe('secret-code');
  });
});
