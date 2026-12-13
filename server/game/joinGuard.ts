/**
 * Join abuse controls shared by GET /api/join/:pin and the 'player:join' socket event
 * (docs/ARCHITECTURE.md §8 "Joining and rate limits").
 *
 * At an office event dozens of phones often share ONE public IP (NAT), so successful joins
 * must not be throttled per IP the way PIN guessing is:
 *  - PIN misses (unknown or malformed PIN) are STRICT: `pinMiss` per client IP, one budget shared
 *    by the HTTP lookup and the socket join. Once it is used up EVERY lookup from that IP is
 *    refused until the window ends (hits too), so a guesser cannot tell live PINs apart. A PIN
 *    whose game ended recently is not a guess (phones reloading the previous game's join page) and
 *    is not counted — see GameManager.resolveJoinPin().
 *  - Requests against a live session are GENEROUS and keyed by session + IP: the per-session player
 *    cap, the host's join lock and nickname uniqueness already bound what a joiner can do.
 *  - One socket may attempt `perSocket` joins per minute (a phone joins once, plus a few
 *    nickname retries).
 *
 * The client IP must be the real one: Express routes use req.ip (honours 'trust proxy');
 * sockets use forwardedClientIp() with the same hop-count rule.
 */
import { LIMITS } from '../../shared/constants.ts';
import { logger } from '../lib/log.ts';

export interface WindowLimit {
  windowMs: number;
  max: number;
}

export const JOIN_LIMITS: { pinMiss: WindowLimit; lookupHit: WindowLimit; joinAttempt: WindowLimit; perSocket: WindowLimit } = {
  /**
   * Typo headroom for a whole venue behind one NAT IP. Guessing stays impractical: even with the
   * server's 200 live games among 900 000 PINs, one IP needs ~75 min per live PIN found.
   */
  pinMiss: { windowMs: 60_000, max: 60 },
  /** Phones look a PIN up 1-3 times before joining. */
  lookupHit: { windowMs: 60_000, max: LIMITS.maxPlayersPerSession * 3 },
  joinAttempt: { windowMs: 60_000, max: LIMITS.maxPlayersPerSession },
  perSocket: { windowMs: 60_000, max: 10 },
};

/**
 * Client IP for a socket handshake, mirroring Express's numeric 'trust proxy' (server/app.ts sets
 * it from config.trustProxy): with N trusted hops the address is the entry N positions from the
 * right of [...X-Forwarded-For, remoteAddress] — never the spoofable leftmost entry.
 */
export function forwardedClientIp(xForwardedFor: string | string[] | undefined, remoteAddress: string, trustProxy: number): string {
  if (!(trustProxy > 0)) return remoteAddress;
  const header = Array.isArray(xForwardedFor) ? xForwardedFor.join(',') : (xForwardedFor ?? '');
  const hops = header
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .reverse();
  const chain = [remoteAddress, ...hops];
  return chain[Math.min(trustProxy, chain.length - 1)];
}

/** Fixed-window counters that can also be checked without recording an attempt. */
export class AttemptCounter {
  readonly limit: WindowLimit;
  private readonly enabled: () => boolean;
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();
  private lastSweep = 0;

  constructor(limit: WindowLimit, enabled: () => boolean) {
    this.limit = limit;
    this.enabled = enabled;
  }

  private current(key: string, now: number): { count: number; resetAt: number } | undefined {
    if (now - this.lastSweep > this.limit.windowMs) {
      for (const [k, b] of this.buckets) if (b.resetAt <= now) this.buckets.delete(k);
      this.lastSweep = now;
    }
    const b = this.buckets.get(key);
    return b && b.resetAt > now ? b : undefined;
  }

  /** True when `key` has used its whole budget for the current window. Records nothing. */
  exhausted(key: string): boolean {
    if (!this.enabled()) return false;
    return (this.current(key, Date.now())?.count ?? 0) >= this.limit.max;
  }

  /** Records one attempt and returns the count in the current window (0 when limits are disabled). */
  hit(key: string): number {
    if (!this.enabled()) return 0;
    const now = Date.now();
    let b = this.current(key, now);
    if (!b) {
      b = { count: 0, resetAt: now + this.limit.windowMs };
      this.buckets.set(key, b);
    }
    b.count += 1;
    return b.count;
  }

  reset(): void {
    this.buckets.clear();
  }
}

export class JoinGuard {
  private readonly misses: AttemptCounter;
  private readonly lookups: AttemptCounter;
  private readonly joins: AttemptCounter;
  private readonly sockets: AttemptCounter;

  /** `enabled` is read on every call (false when config.disableRateLimit is set). */
  constructor(enabled: () => boolean, limits = JOIN_LIMITS) {
    this.misses = new AttemptCounter(limits.pinMiss, enabled);
    this.lookups = new AttemptCounter(limits.lookupHit, enabled);
    this.joins = new AttemptCounter(limits.joinAttempt, enabled);
    this.sockets = new AttemptCounter(limits.perSocket, enabled);
  }

  /** Check BEFORE resolving a PIN: false once this IP has used up its PIN-miss budget. */
  mayResolvePin(ip: string): boolean {
    return !this.misses.exhausted(ip);
  }

  /** An unknown or malformed PIN was requested from `ip`. */
  recordMiss(ip: string): void {
    if (this.misses.hit(ip) === this.misses.limit.max) logger.warn('join_rate_limited', { scope: 'pin_miss' });
  }

  /** GET /api/join/:pin found the live session `sessionId`. */
  allowLookupHit(sessionId: string, ip: string): boolean {
    return this.allow(this.lookups, `${sessionId}:${ip}`, 'lookup', sessionId);
  }

  /** 'player:join' for the live session `sessionId` (successful or not: nickname taken, locked, full). */
  allowJoinAttempt(sessionId: string, ip: string): boolean {
    return this.allow(this.joins, `${sessionId}:${ip}`, 'join', sessionId);
  }

  /** Any 'player:join' on this socket. */
  allowSocketAttempt(socketId: string): boolean {
    return this.allow(this.sockets, socketId, 'socket');
  }

  reset(): void {
    for (const c of [this.misses, this.lookups, this.joins, this.sockets]) c.reset();
  }

  private allow(counter: AttemptCounter, key: string, scope: string, sessionId?: string): boolean {
    const n = counter.hit(key);
    if (n <= counter.limit.max) return true;
    // Log once per key and window, not per refused attempt (no IPs, PINs or nicknames in logs).
    if (n === counter.limit.max + 1) logger.warn('join_rate_limited', { scope, sessionId });
    return false;
  }
}
