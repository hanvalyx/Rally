/**
 * Email + password auth (mounted at /api/auth) — docs/ARCHITECTURE.md §5.
 *   POST /register  201 { user } + session cookie | 409 email_taken
 *   POST /login     200 { user } + session cookie | 401 invalid_credentials
 *   POST /logout    204, deletes the session row and clears the cookie
 *   GET  /me        200 { user } | 401
 *
 * Login does not reveal whether an email exists: the same 401 message is used and an
 * scrypt verification runs against a dummy hash for unknown emails to equalise timing.
 */
import { Router, type Request, type Response } from 'express';
import type { AppContext } from '../context.ts';
import { one, run } from '../db/db.ts';
import { hashPassword, newId, randomToken, safeEqual, sha256, verifyPassword } from '../lib/crypto.ts';
import { HttpError, parseBody } from '../lib/http.ts';
import { rateLimitMiddleware } from '../lib/rateLimit.ts';
import { loginSchema, registerSchema } from '../../shared/validation.ts';
import type { PublicUser } from '../../shared/types.ts';
import {
  clearSessionCookie,
  createLoginSession,
  currentUser,
  destroyLoginSession,
  SESSION_COOKIE,
  setSessionCookie,
  toPublicUser,
} from './session.ts';

const INVALID_CREDENTIALS = 'Incorrect email or password';

let dummyHash: Promise<string> | undefined;
/** A real scrypt hash of a random secret, computed once, used to burn equal time for unknown emails. */
function getDummyHash(): Promise<string> {
  if (!dummyHash) {
    dummyHash = hashPassword(randomToken(16));
    dummyHash.catch(() => (dummyHash = undefined));
  }
  return dummyHash;
}

/**
 * Sign-up codes are shared passphrases typed on phones and laptops: ignore case, surrounding and
 * repeated whitespace, and Unicode width/compatibility differences so autocapitalisation or a
 * stray space never rejects the right code.
 */
export function normalizeSignupCode(code: string): string {
  return code.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Error && /UNIQUE constraint failed/i.test(err.message);
}

export function authRouter(ctx: AppContext): Router {
  const { db, config } = ctx;
  const router = Router();
  const registerLimit = rateLimitMiddleware('register', { windowMs: 10 * 60_000, max: 5 });
  const loginLimit = rateLimitMiddleware('login', { windowMs: 60_000, max: 10 });
  void getDummyHash(); // warm up so the first unknown-email login is not measurably faster/slower

  /** Rotate the session: drop any session the browser already had, then issue a fresh one. */
  const startSession = (req: Request, res: Response, userId: string) => {
    const previous = (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE];
    if (previous) destroyLoginSession(db, previous);
    setSessionCookie(res, config, createLoginSession(db, userId));
  };

  router.post('/register', registerLimit, async (req, res) => {
    const input = parseBody(registerSchema, req.body);
    // Private deployments: check the sign-up code first, so people without it learn nothing
    // (not even whether an email is registered). Hash both sides for a constant-time compare.
    if (config.signupCode && !safeEqual(sha256(normalizeSignupCode(input.signupCode ?? '')), sha256(normalizeSignupCode(config.signupCode)))) {
      throw new HttpError(403, 'signup_code_invalid', 'That sign-up code isn’t right. Ask the person who runs this Rally server for it.');
    }
    const emailTaken = () => new HttpError(409, 'email_taken', 'An account with this email already exists');
    if (one(db, 'SELECT 1 AS ok FROM users WHERE email = ?', input.email)) throw emailTaken();

    const passwordHash = await hashPassword(input.password);
    const user: PublicUser = { id: newId(), email: input.email, displayName: input.displayName };
    try {
      run(
        db,
        'INSERT INTO users (id, email, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)',
        user.id,
        user.email,
        user.displayName,
        passwordHash,
        Date.now(),
      );
    } catch (err) {
      if (isUniqueViolation(err)) throw emailTaken(); // lost a race with a concurrent registration
      throw err;
    }
    startSession(req, res, user.id);
    res.status(201).json({ user });
  });

  router.post('/login', loginLimit, async (req, res) => {
    const input = parseBody(loginSchema, req.body);
    const row = one<{ id: string; email: string; display_name: string; password_hash: string }>(
      db,
      'SELECT id, email, display_name, password_hash FROM users WHERE email = ?',
      input.email,
    );
    let ok = false;
    if (row) ok = await verifyPassword(input.password, row.password_hash);
    else await verifyPassword(input.password, await getDummyHash()); // same cost, result ignored
    if (!row || !ok) throw new HttpError(401, 'invalid_credentials', INVALID_CREDENTIALS);
    startSession(req, res, row.id);
    res.json({ user: toPublicUser(row) });
  });

  router.post('/logout', (req, res) => {
    const token = (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE];
    if (token) destroyLoginSession(db, token);
    clearSessionCookie(res, config);
    res.status(204).end();
  });

  router.get('/me', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ user: currentUser(req) });
  });

  return router;
}
