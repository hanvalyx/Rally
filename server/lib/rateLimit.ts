/**
 * In-memory fixed-window rate limiter (single-process MVP; swap for Redis when scaling out).
 *
 *   const limiter = createRateLimiter({ windowMs: 60_000, max: 10 });
 *   if (!limiter.hit(`login:${ip}`)) throw tooMany();
 *
 * `rateLimitMiddleware` wraps it for Express routes keyed by IP (+ optional suffix).
 */
import { isIP } from 'node:net';
import type { NextFunction, Request, Response } from 'express';
import { tooMany } from './http.ts';

export interface RateLimiter {
  /** Records a hit; returns false when the key is over its limit for the current window. */
  hit(key: string): boolean;
  reset(key?: string): void;
}

let globallyDisabled = false;
export function setRateLimitDisabled(disabled: boolean) {
  globallyDisabled = disabled;
}

export function createRateLimiter(opts: { windowMs: number; max: number }): RateLimiter {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  let lastSweep = Date.now();
  return {
    hit(key) {
      if (globallyDisabled) return true;
      const now = Date.now();
      if (now - lastSweep > opts.windowMs) {
        for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
        lastSweep = now;
      }
      const b = buckets.get(key);
      if (!b || b.resetAt <= now) {
        buckets.set(key, { count: 1, resetAt: now + opts.windowMs });
        return true;
      }
      b.count += 1;
      return b.count <= opts.max;
    },
    reset(key) {
      if (key === undefined) buckets.clear();
      else buckets.delete(key);
    },
  };
}

let clientIpHeader = '';
/**
 * CLIENT_IP_HEADER (e.g. `cf-connecting-ip`): a header that the hosting platform's edge proxy
 * always sets to the real client address and that clients cannot forge (Cloudflare overwrites
 * it). Used on hosts with a multi-hop proxy chain (Render: Cloudflare → Render proxy → app),
 * where a fixed TRUST_PROXY hop count would either collapse every visitor onto one proxy IP or,
 * if set too high, let clients spoof X-Forwarded-For. Only enable it when ALL traffic passes
 * through that edge. Empty = use the TRUST_PROXY-based address.
 */
export function setClientIpHeader(header: string) {
  clientIpHeader = header.trim().toLowerCase();
}

/** The configured edge header's address when it holds a valid IP, else `fallback`. */
export function ipFromHeaders(headers: Record<string, string | string[] | undefined>, fallback: string): string {
  if (clientIpHeader) {
    const raw = headers[clientIpHeader];
    const value = (Array.isArray(raw) ? raw[0] : raw)?.split(',')[0]?.trim();
    if (value && isIP(value)) return value;
  }
  return fallback;
}

/** Real client address for rate limiting (edge header, else Express req.ip which honours 'trust proxy'). */
export function clientIp(req: Request): string {
  return ipFromHeaders(req.headers, req.ip ?? req.socket.remoteAddress ?? 'unknown');
}

export function rateLimitMiddleware(name: string, opts: { windowMs: number; max: number }) {
  const limiter = createRateLimiter(opts);
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!limiter.hit(`${name}:${clientIp(req)}`)) return next(tooMany());
    next();
  };
}
