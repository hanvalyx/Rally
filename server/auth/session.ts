/**
 * Cookie-based login sessions.
 * Cookie `rally_sid` holds a random 256-bit token; only its SHA-256 is stored (auth_sessions).
 */
import type { NextFunction, Request, Response } from 'express';
import type { DB } from '../db/db.ts';
import { one, run } from '../db/db.ts';
import { randomToken, sha256 } from '../lib/crypto.ts';
import { unauthorized } from '../lib/http.ts';
import type { AppConfig } from '../config.ts';
import type { PublicUser } from '../../shared/types.ts';

export const SESSION_COOKIE = 'rally_sid';
export const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: PublicUser;
    }
  }
}

interface UserRow {
  id: string;
  email: string;
  display_name: string;
}

export function toPublicUser(row: UserRow): PublicUser {
  return { id: row.id, email: row.email, displayName: row.display_name };
}

export function createLoginSession(db: DB, userId: string): string {
  const token = randomToken();
  const now = Date.now();
  run(db, 'INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)', sha256(token), userId, now, now + SESSION_TTL_MS);
  return token;
}

export function destroyLoginSession(db: DB, token: string): void {
  run(db, 'DELETE FROM auth_sessions WHERE token_hash = ?', sha256(token));
}

export function userForToken(db: DB, token: string | undefined): PublicUser | null {
  if (!token || token.length > 128) return null;
  const row = one<UserRow>(
    db,
    `SELECT u.id, u.email, u.display_name FROM auth_sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`,
    sha256(token),
    Date.now(),
  );
  return row ? toPublicUser(row) : null;
}

export function setSessionCookie(res: Response, config: AppConfig, token: string): void {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    maxAge: SESSION_TTL_MS,
    path: '/',
  });
}

export function clearSessionCookie(res: Response, config: AppConfig): void {
  res.clearCookie(SESSION_COOKIE, { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/' });
}

/** Populates req.user when a valid session cookie is present. Never rejects. */
export function loadUser(db: DB) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const token = (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE];
    req.user = userForToken(db, token) ?? undefined;
    next();
  };
}

export function requireUser(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(unauthorized());
  next();
}

/** Returns the signed-in user or throws 401 (for use inside handlers). */
export function currentUser(req: Request): PublicUser {
  if (!req.user) throw unauthorized();
  return req.user;
}

/**
 * Parse the session cookie out of a raw Cookie header (Socket.IO handshakes).
 * The header is attacker-controlled and arrives before any authentication, so this must never
 * throw: a malformed value (e.g. a broken percent-escape) simply means "not signed in".
 */
export function userFromCookieHeader(db: DB, cookieHeader: string | undefined): PublicUser | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === SESSION_COOKIE) {
      let token: string;
      try {
        token = decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return null;
      }
      return userForToken(db, token);
    }
  }
  return null;
}

export function purgeExpiredSessions(db: DB): void {
  run(db, 'DELETE FROM auth_sessions WHERE expires_at <= ?', Date.now());
}
