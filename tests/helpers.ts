/**
 * Shared integration-test helpers. Every suite gets an isolated server:
 *   const srv = await startTestServer();
 *   const alice = new ApiClient(srv.baseUrl); await alice.register('a@x.test', 'password1', 'Alice');
 *   const sock = await connectSocket(srv.baseUrl, '/game', alice.cookie);
 *   ...
 *   await srv.close();
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { io as ioClient, type Socket } from 'socket.io-client';
import { createApp, type RunningApp } from '../server/app.ts';
import type { AppConfig } from '../server/config.ts';
import type { DB } from '../server/db/db.ts';
import { run, tx } from '../server/db/db.ts';
import { createLoginSession, SESSION_COOKIE } from '../server/auth/session.ts';
import { newId } from '../server/lib/crypto.ts';
import type { QuestionType, QuizSnapshot, SnapshotQuestion } from '../shared/types.ts';

export interface TestServer {
  app: RunningApp;
  port: number;
  baseUrl: string;
  tmpDir: string;
  close(): Promise<void>;
}

export async function startTestServer(overrides: Partial<AppConfig> = {}): Promise<TestServer> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rally-test-'));
  const app = createApp({
    databasePath: path.join(tmpDir, 'test.db'),
    uploadDir: path.join(tmpDir, 'uploads'),
    clientDistDir: path.join(tmpDir, 'no-client'),
    countdownMs: 50,
    disableRateLimit: true,
    logRequests: false,
    publicUrl: '',
    cookieSecure: false,
    signupCode: '',
    clientIpHeader: '',
    // The production default; pinned so a DEFAULT_THEME in the developer's shell cannot change results.
    defaultTheme: 'auto',
    port: 0,
    ...overrides,
  });
  const port = await app.listen(0);
  return {
    app,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    tmpDir,
    async close() {
      await app.close();
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        /* Windows may hold the WAL briefly; ignore */
      }
    },
  };
}

export interface ApiResponse<T = any> {
  status: number;
  body: T;
  headers: Headers;
  text: string;
}

/** fetch wrapper with a cookie jar and the CSRF header. */
export class ApiClient {
  baseUrl: string;
  cookie = '';
  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  async request<T = any>(
    method: string,
    p: string,
    body?: unknown,
    opts: { headers?: Record<string, string>; csrf?: boolean; form?: FormData } = {},
  ): Promise<ApiResponse<T>> {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.csrf !== false) headers['X-Requested-With'] = 'rally';
    if (this.cookie) headers.cookie = this.cookie;
    let payload: BodyInit | undefined;
    if (opts.form) payload = opts.form;
    else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(this.baseUrl + p, { method, headers, body: payload, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const [name, ...rest] = pair.split('=');
      if (name.trim() === SESSION_COOKIE) {
        const value = rest.join('=');
        this.cookie = value ? `${SESSION_COOKIE}=${value}` : '';
      }
    }
    const text = await res.text();
    let parsed: any = undefined;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = undefined;
    }
    return { status: res.status, body: parsed as T, headers: res.headers, text };
  }

  get<T = any>(p: string) {
    return this.request<T>('GET', p);
  }
  post<T = any>(p: string, body: unknown = {}) {
    return this.request<T>('POST', p, body);
  }
  put<T = any>(p: string, body: unknown) {
    return this.request<T>('PUT', p, body);
  }
  patch<T = any>(p: string, body: unknown) {
    return this.request<T>('PATCH', p, body);
  }
  delete<T = any>(p: string) {
    return this.request<T>('DELETE', p);
  }

  async register(email: string, password = 'password123', displayName = email.split('@')[0]) {
    return this.post('/api/auth/register', { email, password, displayName });
  }
  async login(email: string, password = 'password123') {
    return this.post('/api/auth/login', { email, password });
  }
}

/**
 * Create a user + login session directly in the DB (no HTTP), returning a cookie header value.
 * Useful for suites that must not depend on the auth routes.
 */
export function createUserDirect(db: DB, email: string, displayName = email.split('@')[0]): { userId: string; cookie: string } {
  const userId = newId();
  run(db, 'INSERT INTO users (id, email, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)', userId, email, displayName, 'scrypt$invalid', Date.now());
  const token = createLoginSession(db, userId);
  return { userId, cookie: `${SESSION_COOKIE}=${token}` };
}

/** Build a snapshot question with sensible defaults. Option ids are o1..oN; `correct` lists correct indexes. */
export function snapQuestion(
  type: QuestionType,
  opts: { prompt?: string; options?: string[]; correct?: number[]; durationSec?: number; points?: number; imageKey?: string | null } = {},
): SnapshotQuestion {
  const texts = opts.options ?? (type === 'truefalse' ? ['True', 'False'] : ['A', 'B', 'C', 'D']);
  const correct = new Set(opts.correct ?? (type === 'poll' ? [] : [0]));
  const qid = newId();
  return {
    id: qid,
    type,
    prompt: opts.prompt ?? `Question ${qid.slice(0, 4)}`,
    imageKey: opts.imageKey ?? null,
    imageAlt: '',
    durationSec: opts.durationSec ?? 20,
    points: opts.points ?? (type === 'poll' ? 0 : 1000),
    explanation: '',
    options: texts.map((text, i) => ({ id: `${qid.slice(0, 8)}-o${i + 1}`, text, imageKey: null, imageAlt: '', isCorrect: correct.has(i) })),
  };
}

/**
 * Insert a quiz that is already published (quiz row + snapshot v1) directly in the DB.
 * Lets game tests run without the quiz-editing routes.
 */
export function insertPublishedQuiz(
  db: DB,
  ownerId: string,
  questions: SnapshotQuestion[],
  title = 'Test Quiz',
): { quizId: string; snapshotId: string; snapshot: QuizSnapshot } {
  const quizId = newId();
  const snapshotId = newId();
  const now = Date.now();
  const snapshot: QuizSnapshot = { quizId, version: 1, title, description: '', publishedAt: now, questions };
  tx(db, () => {
    run(
      db,
      `INSERT INTO quizzes (id, owner_id, title, description, published_version, has_unpublished_changes, created_at, updated_at)
       VALUES (?, ?, ?, '', 1, 0, ?, ?)`,
      quizId,
      ownerId,
      title,
      now,
      now,
    );
    run(
      db,
      'INSERT INTO quiz_snapshots (id, quiz_id, version, content, published_by, created_at) VALUES (?, ?, 1, ?, ?, ?)',
      snapshotId,
      quizId,
      JSON.stringify(snapshot),
      ownerId,
      now,
    );
  });
  return { quizId, snapshotId, snapshot };
}

export function connectSocket(baseUrl: string, ns: '/game' | '/editor', cookie?: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = ioClient(baseUrl + ns, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      extraHeaders: cookie ? { cookie } : {},
    });
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error(`socket connect timeout (${ns})`));
    }, 5000);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

export function emitAck<T = any>(socket: Socket, event: string, payload: unknown, timeoutMs = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    socket.timeout(timeoutMs).emit(event, payload, (err: Error | null, res: T) => (err ? reject(new Error(`ack timeout: ${event}`)) : resolve(res)));
  });
}

/** Resolve with the first `event` payload matching `predicate`. */
export function waitFor<T = any>(socket: Socket, event: string, predicate: (payload: T) => boolean = () => true, timeoutMs = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const handler = (payload: T) => {
      if (!predicate(payload)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(payload);
    };
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`timeout waiting for ${event}`));
    }, timeoutMs);
    socket.on(event, handler);
  });
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A tiny valid 1x1 PNG (for upload tests). */
export const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
