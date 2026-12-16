import path from 'node:path';
import { isThemePreference, type ThemePreference } from '../shared/theme.ts';
import { logger } from './lib/log.ts';

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`Env var ${name} must be a number`);
  return n;
}

function bool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return raw === '1' || raw.toLowerCase() === 'true';
}

/** DEFAULT_THEME: auto | classic | christmas (case-insensitive). Empty → 'auto'; anything else → 'auto' + a warning. */
export function parseDefaultTheme(raw: string | undefined): ThemePreference {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === '') return 'auto';
  if (isThemePreference(value)) return value;
  logger.warn('invalid DEFAULT_THEME, using auto', { value: raw, allowed: ['auto', 'classic', 'christmas'] });
  return 'auto';
}

export interface AppConfig {
  port: number;
  /** Absolute public origin, e.g. https://quiz.example.com. Empty = derive from request. */
  publicUrl: string;
  databasePath: string;
  uploadDir: string;
  maxUploadBytes: number;
  /**
   * Max total bytes of images stored per account (uploads + copies made by duplicating a quiz).
   * Files are never garbage-collected, so this is what bounds disk use. 0 = unlimited.
   */
  mediaQuotaBytes: number;
  cookieSecure: boolean;
  /** "Get ready" countdown before each question. */
  countdownMs: number;
  sessionIdleMs: number;
  allowedOrigins: string[];
  /** Directory of the built client (served when it exists). */
  clientDistDir: string;
  /** Disable rate limiting (tests only). */
  disableRateLimit: boolean;
  /** Log HTTP requests (token-bearing paths are redacted). */
  logRequests: boolean;
  /** Express 'trust proxy' setting (number of hops). 0 = not behind a proxy. */
  trustProxy: number;
  /** When non-empty, new accounts must supply this code (keeps a public deployment private). */
  signupCode: string;
  /** Edge-proxy header holding the real client IP (e.g. cf-connecting-ip); '' = use trustProxy. */
  clientIpHeader: string;
  /**
   * Look for viewers with no saved preference (GET /api/config) and for live games started without
   * an explicit theme. 'auto' = Christmas from 1 Dec to 6 Jan, else Classic (shared/theme.ts).
   */
  defaultTheme: ThemePreference;
}

/**
 * Public origin: PUBLIC_URL wins; otherwise the URL a hosting platform injects
 * (Render: RENDER_EXTERNAL_URL, Railway: RAILWAY_PUBLIC_DOMAIN); otherwise '' (derive per request).
 */
function detectPublicUrl(): string {
  const env = process.env;
  const raw =
    env.PUBLIC_URL ||
    env.RENDER_EXTERNAL_URL ||
    (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : '');
  return raw.trim().replace(/\/+$/, '');
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const root = process.cwd();
  const publicUrl = detectPublicUrl();
  const base: AppConfig = {
    port: int('PORT', 3000),
    publicUrl,
    databasePath: path.resolve(root, process.env.DATABASE_PATH || './data/rally.db'),
    uploadDir: path.resolve(root, process.env.UPLOAD_DIR || './data/uploads'),
    maxUploadBytes: int('MAX_UPLOAD_BYTES', 5 * 1024 * 1024),
    mediaQuotaBytes: int('MEDIA_QUOTA_BYTES', 1024 * 1024 * 1024),
    cookieSecure: bool('COOKIE_SECURE', publicUrl.startsWith('https://')),
    countdownMs: int('COUNTDOWN_SECONDS', 3) * 1000,
    sessionIdleMs: int('SESSION_IDLE_HOURS', 6) * 3600 * 1000,
    allowedOrigins: (process.env.ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean),
    clientDistDir: path.resolve(root, 'dist/client'),
    disableRateLimit: bool('DISABLE_RATE_LIMIT', false),
    logRequests: bool('LOG_REQUESTS', true),
    trustProxy: int('TRUST_PROXY', 0),
    signupCode: (process.env.SIGNUP_CODE ?? '').trim(),
    clientIpHeader: (process.env.CLIENT_IP_HEADER ?? '').trim().toLowerCase(),
    // An override skips the env var entirely (no warning for a bad DEFAULT_THEME the caller replaces).
    defaultTheme: overrides.defaultTheme ?? parseDefaultTheme(process.env.DEFAULT_THEME),
  };
  return { ...base, ...overrides };
}
