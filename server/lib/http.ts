import type { NextFunction, Request, Response } from 'express';
import type { z } from 'zod';
import { formatZodError } from '../../shared/validation.ts';
import type { ApiErrorBody } from '../../shared/types.ts';
import { logger } from './log.ts';

/** Throw from any route handler; the error middleware renders it as ApiErrorBody. */
export class HttpError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (message: string, details?: unknown) => new HttpError(400, 'bad_request', message, details);
export const unauthorized = (message = 'Please sign in') => new HttpError(401, 'unauthorized', message);
export const forbidden = (message = 'You do not have access to this') => new HttpError(403, 'forbidden', message);
export const notFound = (message = 'Not found') => new HttpError(404, 'not_found', message);
export const conflict = (message: string, details?: unknown) => new HttpError(409, 'conflict', message, details);
export const unprocessable = (message: string, details?: unknown) => new HttpError(422, 'unprocessable', message, details);
export const tooMany = (message = 'Too many requests, slow down') => new HttpError(429, 'rate_limited', message);

/** Parse + validate with a zod schema, throwing a 400 with field details on failure. */
export function parseBody<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const result = schema.safeParse(data ?? {});
  if (!result.success) throw badRequest('Some fields are invalid', formatZodError(result.error));
  return result.data;
}

export function errorMiddleware(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  if (res.headersSent) return;
  let status = 500;
  let body: ApiErrorBody = { error: { code: 'internal', message: 'Something went wrong' } };
  if (err instanceof HttpError) {
    status = err.status;
    body = { error: { code: err.code, message: err.message, details: err.details } };
  } else if (isMulterError(err)) {
    status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    body = { error: { code: 'upload_invalid', message: err.code === 'LIMIT_FILE_SIZE' ? 'Image is too large' : 'Invalid upload' } };
  } else if (isBodyParserError(err)) {
    status = err.status ?? 400;
    body = { error: { code: 'bad_request', message: 'Malformed request body' } };
  } else {
    logger.error('unhandled error', { path: redactPath(req.originalUrl), err: err instanceof Error ? err.stack : String(err) });
  }
  res.status(status).json(body);
}

function isMulterError(err: unknown): err is { name: string; code: string } {
  return typeof err === 'object' && err !== null && (err as { name?: string }).name === 'MulterError';
}

function isBodyParserError(err: unknown): err is { type: string; status?: number } {
  return typeof err === 'object' && err !== null && typeof (err as { type?: unknown }).type === 'string' && 'status' in err;
}

/**
 * Invite token after an `/invite/` or `/invites/` segment anywhere in a URL: in the path
 * (`/invite/<t>`, `/api/invites/<t>/redeem`, any letter case since Express routing is
 * case-insensitive) and percent-encoded in the query (`/login?next=%2Finvite%2F<t>`, also
 * double-encoded `%252F`). The token runs to the next literal `/`, `?`, `#` or `&`, so an
 * encoded value is redacted together with anything encoded after it (over-redaction is fine).
 */
const INVITE_TOKEN_RE = /((?:\/|%(?:25)*2f)invites?(?:\/|%(?:25)*2f))[^/?#&]+/gi;

/** Remove bearer tokens from URLs before logging (invite links carry a secret). */
export function redactPath(p: string): string {
  return p.replace(INVITE_TOKEN_RE, '$1[redacted]');
}
