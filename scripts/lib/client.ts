/**
 * Real-network client helpers for the demo / load-test scripts and the flow test:
 * an HTTP client with a cookie jar + CSRF header, Socket.IO helpers, and a tracker that
 * records every 'session_state' message (with its local receive time) for assertions.
 */
import { io, type Socket } from 'socket.io-client';
import type { GameView, SessionStateMessage } from '../../shared/types.ts';

export const SESSION_COOKIE = 'rally_sid';

export class CheckError extends Error {}

/** Throw a CheckError (reported as a failed step) unless `cond` holds. */
export function check(cond: unknown, message: string): asserts cond {
  if (!cond) throw new CheckError(message);
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

export interface HttpResponse<T = any> {
  status: number;
  body: T;
  text: string;
  headers: Headers;
}

/** Every response observed by any HttpClient (used for secret-leak scans). */
export type ResponseListener = (info: { method: string; path: string; status: number; text: string }) => void;

export class HttpClient {
  readonly baseUrl: string;
  cookie = '';
  private readonly listener?: ResponseListener;

  constructor(baseUrl: string, listener?: ResponseListener) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.listener = listener;
  }

  async request<T = any>(
    method: string,
    path: string,
    body?: unknown,
    opts: { csrf?: boolean; form?: FormData; headers?: Record<string, string> } = {},
  ): Promise<HttpResponse<T>> {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.csrf !== false) headers['X-Requested-With'] = 'rally';
    if (this.cookie) headers.cookie = this.cookie;
    let payload: BodyInit | undefined;
    if (opts.form) payload = opts.form;
    else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(this.baseUrl + path, { method, headers, body: payload, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const eq = pair.indexOf('=');
      if (eq > 0 && pair.slice(0, eq).trim() === SESSION_COOKIE) {
        const value = pair.slice(eq + 1);
        this.cookie = value ? `${SESSION_COOKIE}=${value}` : '';
      }
    }
    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = undefined;
    }
    this.listener?.({ method, path, status: res.status, text });
    return { status: res.status, body: parsed as T, text, headers: res.headers };
  }

  get<T = any>(path: string) {
    return this.request<T>('GET', path);
  }
  post<T = any>(path: string, body: unknown = {}) {
    return this.request<T>('POST', path, body);
  }
  put<T = any>(path: string, body: unknown) {
    return this.request<T>('PUT', path, body);
  }
  patch<T = any>(path: string, body: unknown) {
    return this.request<T>('PATCH', path, body);
  }
  delete<T = any>(path: string) {
    return this.request<T>('DELETE', path);
  }

  /** multipart upload of one image to POST /api/quizzes/:id/media */
  upload<T = any>(quizId: string, data: Buffer, filename: string, mime = 'image/png') {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(data)], { type: mime }), filename);
    return this.request<T>('POST', `/api/quizzes/${quizId}/media`, undefined, { form });
  }
}

/** Assert an HTTP status, including the error body in the message when it differs. */
export function expectStatus<T>(res: HttpResponse<T>, status: number, what: string): T {
  if (res.status !== status) {
    throw new CheckError(`${what}: expected HTTP ${status}, got ${res.status} ${res.text.slice(0, 300)}`);
  }
  return res.body;
}

// ---------------------------------------------------------------------------
// Socket.IO
// ---------------------------------------------------------------------------

export interface ConnectOptions {
  cookie?: string;
  /** Extra handshake headers (e.g. a foreign Origin for security tests). */
  headers?: Record<string, string>;
  timeoutMs?: number;
  transports?: ('websocket' | 'polling')[];
}

export function connectSocket(baseUrl: string, ns: '/game' | '/editor', opts: ConnectOptions = {}): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = io(baseUrl.replace(/\/+$/, '') + ns, {
      transports: opts.transports ?? ['websocket'],
      forceNew: true,
      reconnection: false,
      extraHeaders: { ...(opts.headers ?? {}), ...(opts.cookie ? { cookie: opts.cookie } : {}) },
    });
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error(`socket connect timeout (${ns})`));
    }, opts.timeoutMs ?? 10_000);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      socket.close();
      reject(err);
    });
  });
}

export function emitAck<T = any>(socket: Socket, event: string, payload: unknown, timeoutMs = 10_000): Promise<T> {
  return new Promise((resolve, reject) => {
    socket.timeout(timeoutMs).emit(event, payload, (err: Error | null, res: T) => (err ? reject(new Error(`ack timeout: ${event}`)) : resolve(res)));
  });
}

/** Resolve with the first `event` payload matching `predicate`. */
export function waitForEvent<T = any>(socket: Socket, event: string, predicate: (payload: T) => boolean = () => true, timeoutMs = 10_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const handler = (payload: T) => {
      if (!predicate(payload)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(payload);
    };
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new CheckError(`timeout waiting for "${event}"`));
    }, timeoutMs);
    socket.on(event, handler);
  });
}

export interface TrackedMessage<V extends GameView> {
  msg: SessionStateMessage<V>;
  /** Local Date.now() when the message arrived. */
  receivedAt: number;
}

/** Records every 'session_state' on a socket; lets callers wait for a view matching a predicate. */
export class StateTracker<V extends GameView = GameView> {
  readonly messages: TrackedMessage<V>[] = [];
  readonly label: string;
  private readonly waiters = new Set<(m: TrackedMessage<V>) => void>();

  constructor(socket: Socket, label: string) {
    this.label = label;
    socket.on('session_state', (msg: SessionStateMessage<V>) => {
      const tracked = { msg, receivedAt: Date.now() };
      this.messages.push(tracked);
      for (const w of [...this.waiters]) w(tracked);
    });
  }

  /** Current message count; pass to wait({ from }) to only consider newer messages. */
  mark(): number {
    return this.messages.length;
  }

  last(): V | undefined {
    return this.messages.at(-1)?.msg.view;
  }

  /** Resolve with the first message at index >= from whose view matches; waits if none yet. */
  wait(pred: (v: V, m: SessionStateMessage<V>) => boolean, opts: { from?: number; timeoutMs?: number; what?: string } = {}): Promise<V> {
    const from = opts.from ?? 0;
    for (let i = from; i < this.messages.length; i++) {
      const t = this.messages[i];
      if (pred(t.msg.view, t.msg)) return Promise.resolve(t.msg.view);
    }
    return new Promise((resolve, reject) => {
      const w = (t: TrackedMessage<V>) => {
        if (!pred(t.msg.view, t.msg)) return;
        clearTimeout(timer);
        this.waiters.delete(w);
        resolve(t.msg.view);
      };
      const timer = setTimeout(() => {
        this.waiters.delete(w);
        const last = this.messages.at(-1)?.msg;
        reject(new CheckError(`${this.label}: timeout waiting for ${opts.what ?? 'state'} (last: ${last?.event ?? 'none'} / ${last?.view.phase ?? '-'})`));
      }, opts.timeoutMs ?? 15_000);
      this.waiters.add(w);
    });
  }
}

/** Recursively collect every object key in a payload. */
export function deepKeys(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const v of value) deepKeys(v, out);
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      out.add(k);
      deepKeys(v, out);
    }
  }
  return out;
}

/** Percentile (nearest-rank) of a list of numbers; NaN when empty. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[rank];
}

/** Render rows as a fixed-width text table. */
export function table(headers: readonly string[], rows: readonly (readonly (string | number)[])[], align?: readonly ('l' | 'r')[]): string {
  const cells = [headers.map(String), ...rows.map((r) => r.map(String))];
  const widths = headers.map((_, c) => Math.max(...cells.map((r) => [...(r[c] ?? '')].length)));
  const fmt = (r: readonly string[]) =>
    r
      .map((cell, c) => {
        const pad = widths[c] - [...cell].length;
        return (align?.[c] ?? 'l') === 'r' ? ' '.repeat(pad) + cell : cell + ' '.repeat(pad);
      })
      .join('  ');
  const sep = widths.map((w) => '-'.repeat(w)).join('  ');
  return [fmt(cells[0]), sep, ...cells.slice(1).map(fmt)].join('\n');
}
