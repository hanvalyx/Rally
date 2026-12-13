import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { one } from '../server/db/db.ts';
import { SESSION_COOKIE } from '../server/auth/session.ts';
import { ApiClient, startTestServer, type TestServer } from './helpers.ts';

let srv: TestServer;

beforeAll(async () => {
  srv = await startTestServer();
});

afterAll(async () => {
  await srv.close();
});

function sessionSetCookie(headers: Headers): string | undefined {
  return headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`));
}

describe('auth', () => {
  it('registers, sets an httpOnly session cookie and returns the public user', async () => {
    const api = new ApiClient(srv.baseUrl);
    const res = await api.register('Alice@Example.test', 'password123', '  Alice  ');
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ email: 'alice@example.test', displayName: 'Alice' });
    expect(res.body.user.id).toBeTruthy();
    expect(res.body.user).not.toHaveProperty('passwordHash');
    expect(res.text).not.toContain('scrypt');

    const cookie = sessionSetCookie(res.headers);
    expect(cookie).toBeDefined();
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\//);

    // Password is stored as an scrypt hash, never in plaintext.
    const row = one<{ password_hash: string }>(srv.app.ctx.db, 'SELECT password_hash FROM users WHERE id = ?', res.body.user.id)!;
    expect(row.password_hash.startsWith('scrypt$')).toBe(true);
    expect(row.password_hash).not.toContain('password123');

    const me = await api.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.id).toBe(res.body.user.id);
  });

  it('rejects a duplicate email (case-insensitive) with 409 email_taken', async () => {
    const api = new ApiClient(srv.baseUrl);
    const res = await api.register('ALICE@example.test', 'password123', 'Other');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('email_taken');
    expect(api.cookie).toBe('');
  });

  it('validates the registration body', async () => {
    const api = new ApiClient(srv.baseUrl);
    const short = await api.register('bob@example.test', 'short', 'Bob');
    expect(short.status).toBe(400);
    expect(short.body.error.code).toBe('bad_request');
    expect(Array.isArray(short.body.error.details)).toBe(true);

    const badEmail = await api.register('not-an-email', 'password123', 'Bob');
    expect(badEmail.status).toBe(400);

    const noName = await api.register('bob@example.test', 'password123', '   ');
    expect(noName.status).toBe(400);
  });

  it('logs in with correct credentials', async () => {
    const api = new ApiClient(srv.baseUrl);
    const res = await api.login('alice@example.test', 'password123');
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe('alice@example.test');
    expect(sessionSetCookie(res.headers)).toMatch(/HttpOnly/i);
    expect((await api.get('/api/auth/me')).status).toBe(200);
  });

  it('returns the same 401 for a wrong password and an unknown email', async () => {
    const api = new ApiClient(srv.baseUrl);
    const wrong = await api.login('alice@example.test', 'wrong-password');
    const unknown = await api.login('nobody@example.test', 'password123');
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.code).toBe('invalid_credentials');
    expect(unknown.body).toEqual(wrong.body);
    expect(api.cookie).toBe('');
  });

  it('logout deletes the session row and clears the cookie', async () => {
    const api = new ApiClient(srv.baseUrl);
    await api.login('alice@example.test', 'password123');
    const token = api.cookie.split('=')[1];
    const before = one<{ n: number }>(srv.app.ctx.db, 'SELECT COUNT(*) AS n FROM auth_sessions')!.n;

    const stale = new ApiClient(srv.baseUrl);
    stale.cookie = api.cookie; // simulate the same cookie being replayed later

    const res = await api.post('/api/auth/logout');
    expect(res.status).toBe(204);
    expect(api.cookie).toBe('');
    const after = one<{ n: number }>(srv.app.ctx.db, 'SELECT COUNT(*) AS n FROM auth_sessions')!.n;
    expect(after).toBe(before - 1);
    expect(token).toBeTruthy();

    expect((await api.get('/api/auth/me')).status).toBe(401);
    expect((await stale.get('/api/auth/me')).status).toBe(401);
  });

  it('GET /me without a session is 401', async () => {
    const res = await new ApiClient(srv.baseUrl).get('/api/auth/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('unauthorized');
  });

  it('rejects mutating requests without the CSRF header (403)', async () => {
    const api = new ApiClient(srv.baseUrl);
    const login = await api.request('POST', '/api/auth/login', { email: 'alice@example.test', password: 'password123' }, { csrf: false });
    expect(login.status).toBe(403);
    expect(api.cookie).toBe('');

    const reg = await api.request('POST', '/api/auth/register', { email: 'c@example.test', password: 'password123', displayName: 'C' }, { csrf: false });
    expect(reg.status).toBe(403);

    // Cross-origin request with the header is still rejected.
    const cross = await api.request(
      'POST',
      '/api/auth/login',
      { email: 'alice@example.test', password: 'password123' },
      { headers: { Origin: 'https://evil.example' } },
    );
    expect(cross.status).toBe(403);
  });

  it('rotates the session on login (old cookie stops working)', async () => {
    const api = new ApiClient(srv.baseUrl);
    await api.login('alice@example.test', 'password123');
    const first = api.cookie;
    await api.login('alice@example.test', 'password123');
    expect(api.cookie).not.toBe(first);
    const old = new ApiClient(srv.baseUrl);
    old.cookie = first;
    expect((await old.get('/api/auth/me')).status).toBe(401);
    expect((await api.get('/api/auth/me')).status).toBe(200);
  });
});

describe('auth rate limits', () => {
  let limited: TestServer;
  beforeAll(async () => {
    limited = await startTestServer({ disableRateLimit: false });
  });
  afterAll(async () => {
    await limited.close();
  });

  it('limits login attempts per IP (10/min)', async () => {
    const api = new ApiClient(limited.baseUrl);
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await api.login('x@example.test', 'password123')).status);
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses[10]).toBe(429);
  });
});
