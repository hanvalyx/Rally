/**
 * CSRF / cross-site WebSocket protection.
 * State-changing HTTP requests under /api must carry `X-Requested-With: rally`
 * (a custom header forces a CORS preflight, which this server never approves) and,
 * when an Origin header is present, it must match the request Host or ALLOWED_ORIGINS.
 * Socket.IO handshakes get the same Origin check (they authenticate via cookie).
 */
import type { NextFunction, Request, Response } from 'express';
import type { IncomingMessage } from 'node:http';
import type { AppConfig } from '../config.ts';
import { forbidden } from './http.ts';

export const CSRF_HEADER = 'x-requested-with';
export const CSRF_VALUE = 'rally';

export function isAllowedOrigin(config: AppConfig, origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return true; // non-browser clients (tests, scripts) and same-origin GETs
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (host && parsed.host === host) return true;
  if (config.publicUrl && origin.replace(/\/+$/, '') === config.publicUrl) return true;
  return config.allowedOrigins.includes(origin.replace(/\/+$/, ''));
}

export function csrfGuard(config: AppConfig) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    if (req.get(CSRF_HEADER) !== CSRF_VALUE) return next(forbidden('Missing request header'));
    const host = config.trustProxy ? (req.get('x-forwarded-host') ?? req.get('host')) : req.get('host');
    if (!isAllowedOrigin(config, req.get('origin'), host)) return next(forbidden('Cross-origin request blocked'));
    next();
  };
}

/** For Socket.IO `allowRequest`. */
export function socketOriginAllowed(config: AppConfig, req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  const host = (config.trustProxy ? (req.headers['x-forwarded-host'] as string | undefined) : undefined) ?? req.headers.host;
  return isAllowedOrigin(config, origin, host);
}
