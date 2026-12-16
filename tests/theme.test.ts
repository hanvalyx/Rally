/**
 * Themes (shared/theme.ts): the seasonal 'auto' rule, DEFAULT_THEME, GET /api/config, and the theme a
 * live game is created with — stored with the session (migration 004), sent in every host / display /
 * player view, the PIN lookup and the session list, and kept across a server restart.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io-client';
import { ApiClient, connectSocket, createUserDirect, emitAck, insertPublishedQuiz, snapQuestion, startTestServer, waitFor, type TestServer } from './helpers.ts';
import { createApp, type RunningApp } from '../server/app.ts';
import { loadConfig, parseDefaultTheme, type AppConfig } from '../server/config.ts';
import { migrate, one } from '../server/db/db.ts';
import { logger } from '../server/lib/log.ts';
import { isThemeName, isThemePreference, resolveTheme, seasonalTheme, THEME_LABELS, THEME_PREFERENCES } from '../shared/theme.ts';
import type {
  DisplayView,
  GameView,
  HostView,
  JoinLookup,
  PlayerJoinOk,
  PlayerView,
  PublicConfig,
  SessionCreated,
  SessionListItem,
  SessionStateMessage,
} from '../shared/types.ts';

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const cleanups: (() => Promise<void> | void)[] = [];
const sockets: Socket[] = [];

afterEach(async () => {
  for (const s of sockets.splice(0)) s.close();
  for (const c of cleanups.splice(0).reverse()) await c();
  vi.restoreAllMocks();
});

async function server(overrides: Partial<AppConfig> = {}): Promise<TestServer> {
  const srv = await startTestServer(overrides);
  cleanups.push(() => srv.close());
  return srv;
}

async function gameSocket(baseUrl: string, cookie?: string): Promise<Socket> {
  const s = await connectSocket(baseUrl, '/game', cookie);
  sockets.push(s);
  return s;
}

/** A server with a host and a published quiz; `launch(body)` starts a live game. */
async function world(overrides: Partial<AppConfig> = {}) {
  const srv = await server(overrides);
  const db = srv.app.ctx.db;
  const host = createUserDirect(db, 'host@x.test', 'Host');
  const quiz = insertPublishedQuiz(db, host.userId, [snapQuestion('single'), snapQuestion('truefalse')], 'Holiday Rally');
  const api = new ApiClient(srv.baseUrl);
  api.cookie = host.cookie;
  const launch = (body: unknown = {}) => api.post<SessionCreated>(`/api/quizzes/${quiz.quizId}/sessions`, body);
  const storedTheme = (sessionId: string) => one<{ theme: string }>(db, 'SELECT theme FROM game_sessions WHERE id = ?', sessionId)?.theme;
  return { srv, db, host, quiz, api, launch, storedTheme };
}

/** Emit `event` and resolve with the first session_state view that follows (listener armed first). */
async function viewAfter<V extends GameView>(socket: Socket, event: string, payload: unknown, pred: (v: V) => boolean = () => true): Promise<{ ack: any; view: V }> {
  const next = waitFor<SessionStateMessage<V>>(socket, 'session_state', (m) => pred(m.view));
  const ack = await emitAck(socket, event, payload);
  expect(ack).toMatchObject({ ok: true });
  return { ack, view: (await next).view };
}

const at = (y: number, month: number, d: number, h = 12, min = 0, s = 0) => new Date(y, month - 1, d, h, min, s);

// ---------------------------------------------------------------------------
// shared/theme.ts
// ---------------------------------------------------------------------------

describe('seasonalTheme / resolveTheme', () => {
  it('is Christmas from 1 December to 6 January inclusive (local date), Classic otherwise', () => {
    expect(seasonalTheme(at(2026, 11, 30, 23, 59, 59))).toBe('classic');
    expect(seasonalTheme(at(2026, 12, 1, 0, 0, 0))).toBe('christmas');
    expect(seasonalTheme(at(2026, 12, 14))).toBe('christmas');
    expect(seasonalTheme(at(2026, 12, 31, 23, 59, 59))).toBe('christmas');
    expect(seasonalTheme(at(2027, 1, 1, 0, 0, 0))).toBe('christmas');
    expect(seasonalTheme(at(2027, 1, 6, 23, 59, 59))).toBe('christmas');
    expect(seasonalTheme(at(2027, 1, 7, 0, 0, 0))).toBe('classic');
    expect(seasonalTheme(at(2027, 7, 15))).toBe('classic');
    expect(seasonalTheme(at(2028, 2, 29))).toBe('classic');
  });

  it('a fixed preference wins over the season; auto / missing follows it', () => {
    const december = at(2026, 12, 14);
    const july = at(2026, 7, 14);
    expect(resolveTheme('classic', december)).toBe('classic');
    expect(resolveTheme('christmas', july)).toBe('christmas');
    expect(resolveTheme('auto', december)).toBe('christmas');
    expect(resolveTheme('auto', july)).toBe('classic');
    expect(resolveTheme(null, december)).toBe('christmas');
    expect(resolveTheme(undefined, july)).toBe('classic');
  });

  it('guards and labels cover exactly the known values', () => {
    expect(THEME_PREFERENCES).toEqual(['auto', 'classic', 'christmas']);
    expect(THEME_PREFERENCES.every(isThemePreference)).toBe(true);
    expect(Object.keys(THEME_LABELS).sort()).toEqual(['auto', 'christmas', 'classic']);
    expect([isThemeName('classic'), isThemeName('christmas'), isThemeName('auto'), isThemeName('Classic'), isThemeName(null)]).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
    expect([isThemePreference('auto'), isThemePreference('dark'), isThemePreference(undefined)]).toEqual([true, false, false]);
  });
});

// ---------------------------------------------------------------------------
// DEFAULT_THEME + GET /api/config
// ---------------------------------------------------------------------------

describe('DEFAULT_THEME', () => {
  const saved = process.env.DEFAULT_THEME;
  afterEach(() => {
    if (saved === undefined) delete process.env.DEFAULT_THEME;
    else process.env.DEFAULT_THEME = saved;
  });

  it("defaults to 'auto' and accepts auto | classic | christmas (trimmed, any case)", () => {
    delete process.env.DEFAULT_THEME;
    expect(loadConfig().defaultTheme).toBe('auto');
    const cases: [string, string][] = [
      ['', 'auto'],
      ['auto', 'auto'],
      ['classic', 'classic'],
      ['christmas', 'christmas'],
      [' Christmas ', 'christmas'],
      ['CLASSIC', 'classic'],
    ];
    for (const [raw, want] of cases) {
      process.env.DEFAULT_THEME = raw;
      expect(loadConfig().defaultTheme, JSON.stringify(raw)).toBe(want);
    }
    expect(parseDefaultTheme(undefined)).toBe('auto');
  });

  it("falls back to 'auto' with a warning for an unknown value; an explicit override skips the env var", () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    process.env.DEFAULT_THEME = 'halloween';
    expect(loadConfig().defaultTheme).toBe('auto');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/DEFAULT_THEME/);
    expect(warn.mock.calls[0][1]).toMatchObject({ value: 'halloween' });

    warn.mockClear();
    expect(loadConfig({ defaultTheme: 'classic' }).defaultTheme).toBe('classic');
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('GET /api/config', () => {
  it('publishes the default theme for viewers without a saved preference', async () => {
    const auto = await server();
    const res = await new ApiClient(auto.baseUrl).get<PublicConfig>('/api/config');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ maxUploadBytes: 5 * 1024 * 1024, signupCodeRequired: false, defaultTheme: 'auto' });

    for (const defaultTheme of ['classic', 'christmas'] as const) {
      const srv = await server({ defaultTheme });
      expect((await new ApiClient(srv.baseUrl).get<PublicConfig>('/api/config')).body.defaultTheme).toBe(defaultTheme);
    }
  });
});

// ---------------------------------------------------------------------------
// Live games
// ---------------------------------------------------------------------------

describe('POST /api/quizzes/:id/sessions theme', () => {
  it('stores the theme the host sends, whatever the server default', async () => {
    const w = await world({ defaultTheme: 'classic' });
    const xmas = await w.launch({ theme: 'christmas' });
    expect(xmas.status).toBe(201);
    expect(xmas.body.theme).toBe('christmas');
    expect(w.storedTheme(xmas.body.sessionId)).toBe('christmas');
    expect(w.srv.app.ctx.games.get(xmas.body.sessionId)?.theme).toBe('christmas');

    const versioned = await w.launch({ snapshotVersion: 1, theme: 'christmas' });
    expect([versioned.status, versioned.body.theme]).toEqual([201, 'christmas']);

    const w2 = await world({ defaultTheme: 'christmas' });
    const classic = await w2.launch({ theme: 'classic' });
    expect([classic.status, classic.body.theme, w2.storedTheme(classic.body.sessionId)]).toEqual([201, 'classic', 'classic']);
  });

  it('rejects an unknown theme with 400 (auto must be resolved by the client) and starts nothing', async () => {
    const w = await world();
    for (const theme of ['halloween', 'auto', 'Christmas', '', 1, null, ['classic']]) {
      const res = await w.api.post(`/api/quizzes/${w.quiz.quizId}/sessions`, { theme });
      expect(res.status, JSON.stringify(theme)).toBe(400);
      expect(res.body.error.code).toBe('bad_request');
    }
    expect(w.srv.app.ctx.games.activeCount()).toBe(0);
    expect(one<{ n: number }>(w.db, 'SELECT COUNT(*) AS n FROM game_sessions')?.n).toBe(0);
  });

  it("without a theme uses the server default, resolving 'auto' on the server's date", async () => {
    for (const defaultTheme of ['classic', 'christmas'] as const) {
      const w = await world({ defaultTheme });
      const res = await w.launch();
      expect([res.status, res.body.theme, w.storedTheme(res.body.sessionId)]).toEqual([201, defaultTheme, defaultTheme]);
    }

    const w = await world({ defaultTheme: 'auto' });
    const games = w.srv.app.ctx.games;
    const realClock = games.clock;
    try {
      const cases: [Date, string][] = [
        [at(2026, 12, 14), 'christmas'],
        [at(2026, 7, 1), 'classic'],
        [at(2027, 1, 6, 23, 0), 'christmas'],
        [at(2027, 1, 7, 9, 0), 'classic'],
      ];
      for (const [date, want] of cases) {
        games.clock = { now: () => date.getTime() };
        expect(games.defaultTheme()).toBe(want);
        const res = await w.launch();
        expect(res.status).toBe(201);
        expect(res.body.theme, date.toDateString()).toBe(want);
        expect(w.storedTheme(res.body.sessionId)).toBe(want);
      }
    } finally {
      games.clock = realClock;
    }
  });
});

describe('the game theme reaches every screen', () => {
  it('host, display and player views, the PIN lookup and the session list carry the game theme', async () => {
    const w = await world({ defaultTheme: 'classic' });
    const xmas = (await w.launch({ theme: 'christmas' })).body;
    const plain = (await w.launch()).body;
    expect([xmas.theme, plain.theme]).toEqual(['christmas', 'classic']);

    // PIN lookup (the join page switches look before the player joins).
    const anon = new ApiClient(w.srv.baseUrl);
    expect((await anon.get<JoinLookup>(`/api/join/${xmas.pin}`)).body).toMatchObject({ theme: 'christmas', sessionId: xmas.sessionId, joinable: true });
    expect((await anon.get<JoinLookup>(`/api/join/${plain.pin}`)).body).toMatchObject({ theme: 'classic', sessionId: plain.sessionId });

    // Host, display and player views.
    const hostSock = await gameSocket(w.srv.baseUrl, w.host.cookie);
    const host = await viewAfter<HostView>(hostSock, 'host:attach', { sessionId: xmas.sessionId });
    expect(host.view).toMatchObject({ role: 'host', theme: 'christmas', phase: 'LOBBY' });
    const displaySock = await gameSocket(w.srv.baseUrl);
    const display = await viewAfter<DisplayView>(displaySock, 'display:attach', { sessionId: xmas.sessionId });
    expect(display.view).toMatchObject({ role: 'display', theme: 'christmas' });
    const playerSock = await gameSocket(w.srv.baseUrl);
    const player = await viewAfter<PlayerView>(playerSock, 'player:join', { pin: xmas.pin, nickname: 'Rudolph' });
    expect(player.view).toMatchObject({ role: 'player', theme: 'christmas', me: { playerId: (player.ack as PlayerJoinOk).playerId } });

    // ...and keep it through phase changes.
    const countdown = waitFor<SessionStateMessage<PlayerView>>(playerSock, 'session_state', (m) => m.view.phase === 'COUNTDOWN');
    expect(await emitAck(hostSock, 'host:action', { sessionId: xmas.sessionId, action: 'start' })).toEqual({ ok: true });
    expect((await countdown).view.theme).toBe('christmas');

    // The classic game next to it is unaffected.
    const plainDisplay = await gameSocket(w.srv.baseUrl);
    expect((await viewAfter<DisplayView>(plainDisplay, 'display:attach', { sessionId: plain.sessionId })).view.theme).toBe('classic');

    // Session list: by quiz, by host, single.
    const themes = (items: SessionListItem[]) => Object.fromEntries(items.map((s) => [s.sessionId, s.theme]));
    const expected = { [xmas.sessionId]: 'christmas', [plain.sessionId]: 'classic' };
    expect(themes((await w.api.get<{ sessions: SessionListItem[] }>(`/api/quizzes/${w.quiz.quizId}/sessions`)).body.sessions)).toEqual(expected);
    expect(themes((await w.api.get<{ sessions: SessionListItem[] }>('/api/sessions')).body.sessions)).toEqual(expected);
    expect((await w.api.get<{ session: SessionListItem }>(`/api/sessions/${xmas.sessionId}`)).body.session.theme).toBe('christmas');
  });
});

describe('server restart', () => {
  it('a game keeps its theme after a restart, even when the new default differs (live and already-ended games)', async () => {
    const srv = await startTestServer({ defaultTheme: 'classic' });
    let srvClosed = false;
    cleanups.push(async () => {
      if (!srvClosed) await srv.close();
    });
    const db = srv.app.ctx.db;
    const host = createUserDirect(db, 'host@x.test', 'Host');
    const quiz = insertPublishedQuiz(db, host.userId, [snapQuestion('single')], 'Holiday Rally');
    const api = new ApiClient(srv.baseUrl);
    api.cookie = host.cookie;
    const live = (await api.post<SessionCreated>(`/api/quizzes/${quiz.quizId}/sessions`, { theme: 'christmas' })).body;
    const ended = (await api.post<SessionCreated>(`/api/quizzes/${quiz.quizId}/sessions`, { theme: 'christmas' })).body;

    const playerSock = await gameSocket(srv.baseUrl);
    const joined = (await viewAfter<PlayerView>(playerSock, 'player:join', { pin: live.pin, nickname: 'Comet' })).ack as PlayerJoinOk;
    const hostSock = await gameSocket(srv.baseUrl, host.cookie);
    expect(await emitAck(hostSock, 'host:action', { sessionId: ended.sessionId, action: 'cancel' })).toEqual({ ok: true });
    for (const s of sockets.splice(0)) s.close();

    // Restart on the same database with a server default that is NOT the games' theme.
    const tmpDir = srv.tmpDir;
    srvClosed = true;
    await srv.app.close();
    cleanups.unshift(() => fs.rmSync(tmpDir, { recursive: true, force: true })); // runs last
    const app2: RunningApp = createApp({
      databasePath: path.join(tmpDir, 'test.db'),
      uploadDir: path.join(tmpDir, 'uploads'),
      clientDistDir: path.join(tmpDir, 'no-client'),
      countdownMs: 50,
      disableRateLimit: true,
      logRequests: false,
      publicUrl: '',
      signupCode: '',
      clientIpHeader: '',
      defaultTheme: 'classic',
      port: 0,
    });
    cleanups.push(() => app2.close());
    const baseUrl = `http://127.0.0.1:${await app2.listen(0)}`;

    expect(app2.ctx.games.get(live.sessionId)?.theme).toBe('christmas');
    expect((await new ApiClient(baseUrl).get<JoinLookup>(`/api/join/${live.pin}`)).body.theme).toBe('christmas');

    const host2 = await gameSocket(baseUrl, host.cookie);
    expect((await viewAfter<HostView>(host2, 'host:attach', { sessionId: live.sessionId })).view).toMatchObject({ theme: 'christmas', phase: 'LOBBY' });
    const player2 = await gameSocket(baseUrl);
    const resumed = await viewAfter<PlayerView>(player2, 'player:resume', {
      sessionId: live.sessionId,
      playerId: joined.playerId,
      reconnectToken: joined.reconnectToken,
    });
    expect(resumed.view).toMatchObject({ theme: 'christmas', me: { nickname: 'Comet' } });

    // A game that ended before the restart is hydrated read-only from the DB, theme included.
    const display2 = await gameSocket(baseUrl);
    expect((await viewAfter<DisplayView>(display2, 'display:attach', { sessionId: ended.sessionId })).view).toMatchObject({
      theme: 'christmas',
      phase: 'CANCELLED',
    });

    const api2 = new ApiClient(baseUrl);
    api2.cookie = host.cookie;
    const listed = (await api2.get<{ sessions: SessionListItem[] }>('/api/sessions')).body.sessions;
    expect(listed.map((s) => s.theme)).toEqual(['christmas', 'christmas']);
  });
});

// ---------------------------------------------------------------------------
// Migration 004
// ---------------------------------------------------------------------------

describe('migration 004_session_theme', () => {
  it("adds the column to an existing database: earlier sessions become 'classic', unknown values are rejected", () => {
    const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../server/db/migrations');
    const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
    try {
      // A database as it was before this migration.
      db.exec('CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at INTEGER NOT NULL);');
      for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.sql') && f < '004_session_theme.sql').sort()) {
        db.exec(fs.readFileSync(path.join(dir, f), 'utf8'));
        db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(f, Date.now());
      }
      const insert = (id: string, pin: string, theme?: string) =>
        theme === undefined
          ? db.prepare(`INSERT INTO game_sessions (id, snapshot_id, quiz_id, host_id, pin, phase, status, created_at, updated_at) VALUES (?, 's', 'q', 'h', ?, 'FINISHED', 'finished', 1, 1)`).run(id, pin)
          : db
              .prepare(`INSERT INTO game_sessions (id, snapshot_id, quiz_id, host_id, pin, phase, status, created_at, updated_at, theme) VALUES (?, 's', 'q', 'h', ?, 'FINISHED', 'finished', 1, 1, ?)`)
              .run(id, pin, theme);
      insert('old', '111111');

      expect(migrate(db)).toContain('004_session_theme.sql');
      expect(one(db, 'SELECT theme FROM game_sessions WHERE id = ?', 'old')).toEqual({ theme: 'classic' });
      insert('new', '222222', 'christmas');
      expect(one(db, 'SELECT theme FROM game_sessions WHERE id = ?', 'new')).toEqual({ theme: 'christmas' });
      expect(() => insert('bad', '333333', 'halloween')).toThrow(/CHECK constraint failed/);
      expect(() => insert('null', '444444', null as unknown as string)).toThrow(/NOT NULL constraint failed/);
      expect(migrate(db)).toEqual([]); // idempotent
    } finally {
      db.close();
    }
  });
});
