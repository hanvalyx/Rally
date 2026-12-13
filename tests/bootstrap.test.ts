/**
 * bootstrapOwner(): recreates the operator's account + the published demo quiz on an EMPTY
 * database (cloud hosts with ephemeral disks), and never touches a database that has accounts.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { bootstrapOwner } from '../server/db/seed.ts';
import { ApiClient, startTestServer, type TestServer } from './helpers.ts';

let srv: TestServer | null = null;
afterEach(async () => {
  await srv?.close();
  srv = null;
});

describe('bootstrapOwner', () => {
  it('creates the owner (who can sign in) and a published 10-question demo quiz on an empty database', async () => {
    srv = await startTestServer();
    const { db, storage } = srv.app.ctx;
    const result = await bootstrapOwner(db, storage, { email: 'Me@Example.com ', password: 'my-own-secret-1', displayName: 'Valen' });
    expect(result.created).toBe(true);

    const me = new ApiClient(srv.baseUrl);
    const login = await me.login('me@example.com', 'my-own-secret-1');
    expect(login.status).toBe(200);
    expect(login.body.user.displayName).toBe('Valen');

    const { quizzes } = (await me.get('/api/quizzes')).body;
    expect(quizzes).toHaveLength(1);
    expect(quizzes[0]).toMatchObject({ title: 'Team Kickoff Trivia', questionCount: 10, status: 'published', role: 'owner' });

    // Ready to play: a session can be launched straight away.
    expect((await me.post(`/api/quizzes/${quizzes[0].id}/sessions`)).status).toBe(201);
  });

  it('creates no public demo logins', async () => {
    srv = await startTestServer();
    await bootstrapOwner(srv.app.ctx.db, srv.app.ctx.storage, { email: 'me@example.com', password: 'my-own-secret-1' });
    const users = srv.app.ctx.db.prepare('SELECT email FROM users').all() as { email: string }[];
    expect(users.map((u) => u.email)).toEqual(['me@example.com']);
    expect((await new ApiClient(srv.baseUrl).login('host@demo.test', 'rally-demo-123')).status).toBe(401);
  });

  it('does nothing once any account exists (no data touched, no password reset)', async () => {
    srv = await startTestServer();
    const someone = new ApiClient(srv.baseUrl);
    await someone.register('first@example.com', 'first-password-1');
    const result = await bootstrapOwner(srv.app.ctx.db, srv.app.ctx.storage, { email: 'me@example.com', password: 'my-own-secret-1' });
    expect(result.created).toBe(false);
    const count = srv.app.ctx.db.prepare('SELECT COUNT(*) AS n FROM quizzes').get() as { n: number };
    expect(count.n).toBe(0);
    expect((await new ApiClient(srv.baseUrl).login('me@example.com', 'my-own-secret-1')).status).toBe(401);
  });

  it('is idempotent across restarts on a persistent disk', async () => {
    srv = await startTestServer();
    const owner = { email: 'me@example.com', password: 'my-own-secret-1' };
    expect((await bootstrapOwner(srv.app.ctx.db, srv.app.ctx.storage, owner)).created).toBe(true);
    expect((await bootstrapOwner(srv.app.ctx.db, srv.app.ctx.storage, owner)).created).toBe(false);
    const count = srv.app.ctx.db.prepare('SELECT COUNT(*) AS n FROM quizzes').get() as { n: number };
    expect(count.n).toBe(1);
  });

  it('rejects credentials the sign-up form would reject, creating nothing', async () => {
    srv = await startTestServer();
    await expect(bootstrapOwner(srv.app.ctx.db, srv.app.ctx.storage, { email: 'me@example.com', password: 'short' })).rejects.toThrow();
    await expect(bootstrapOwner(srv.app.ctx.db, srv.app.ctx.storage, { email: 'not-an-email', password: 'long-enough-1' })).rejects.toThrow();
    const n = srv.app.ctx.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number };
    expect(n.n).toBe(0);
  });
});
