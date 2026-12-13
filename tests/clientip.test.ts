/**
 * CLIENT_IP_HEADER: behind a multi-hop edge (Render = Cloudflare → Render proxy → app) per-IP
 * rate limits must key on the edge's client-IP header, not on a shared proxy address.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { normalizeSignupCode } from '../server/auth/routes.ts';
import { ipFromHeaders, setClientIpHeader } from '../server/lib/rateLimit.ts';
import { startTestServer, type TestServer } from './helpers.ts';

let srv: TestServer | null = null;
afterEach(async () => {
  await srv?.close();
  srv = null;
  setClientIpHeader('');
});

describe('ipFromHeaders', () => {
  it('uses the configured header when it holds a valid IP (first entry, any case of name)', () => {
    setClientIpHeader('CF-Connecting-IP');
    expect(ipFromHeaders({ 'cf-connecting-ip': '203.0.113.7' }, '10.0.0.1')).toBe('203.0.113.7');
    expect(ipFromHeaders({ 'cf-connecting-ip': ' 2001:db8::1 ' }, '10.0.0.1')).toBe('2001:db8::1');
    expect(ipFromHeaders({ 'cf-connecting-ip': '203.0.113.7, 198.51.100.2' }, '10.0.0.1')).toBe('203.0.113.7');
  });

  it('falls back when the header is missing or not an IP', () => {
    setClientIpHeader('cf-connecting-ip');
    expect(ipFromHeaders({}, '10.0.0.1')).toBe('10.0.0.1');
    expect(ipFromHeaders({ 'cf-connecting-ip': 'evil; DROP' }, '10.0.0.1')).toBe('10.0.0.1');
    expect(ipFromHeaders({ 'cf-connecting-ip': '' }, '10.0.0.1')).toBe('10.0.0.1');
  });

  it('ignores the header entirely when not configured (it would be client-controlled)', () => {
    setClientIpHeader('');
    expect(ipFromHeaders({ 'cf-connecting-ip': '203.0.113.7' }, '10.0.0.1')).toBe('10.0.0.1');
  });
});

async function loginAttempts(base: string, headers: Record<string, string>, n: number): Promise<number[]> {
  const statuses: number[] = [];
  for (let i = 0; i < n; i++) {
    const res = await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'rally', ...headers },
      body: JSON.stringify({ email: 'nobody@test.dev', password: 'wrong-password' }),
    });
    statuses.push(res.status);
  }
  return statuses;
}

describe('rate limits behind an edge proxy', () => {
  it('with CLIENT_IP_HEADER, one abusive client cannot lock out everyone else', async () => {
    srv = await startTestServer({ disableRateLimit: false, clientIpHeader: 'cf-connecting-ip' });
    const attacker = await loginAttempts(srv.baseUrl, { 'cf-connecting-ip': '198.51.100.66' }, 11);
    expect(attacker.at(-1)).toBe(429); // login limit is 10/min per client
    const someoneElse = await loginAttempts(srv.baseUrl, { 'cf-connecting-ip': '203.0.113.7' }, 1);
    expect(someoneElse[0]).toBe(401); // wrong password, but not rate-limited
  });

  it('without it, every request from the same proxy address shares one bucket (why Render needs it)', async () => {
    srv = await startTestServer({ disableRateLimit: false });
    await loginAttempts(srv.baseUrl, { 'cf-connecting-ip': '198.51.100.66' }, 11);
    const someoneElse = await loginAttempts(srv.baseUrl, { 'cf-connecting-ip': '203.0.113.7' }, 1);
    expect(someoneElse[0]).toBe(429);
  });
});

describe('normalizeSignupCode', () => {
  it('folds case, whitespace and full-width characters', () => {
    expect(normalizeSignupCode('  Team   Rally ')).toBe('team rally');
    expect(normalizeSignupCode('ＴＥＡＭ')).toBe('team');
  });
});
