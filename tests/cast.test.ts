/**
 * Christmas cast (shared/cast.ts, server/cast/*): per-account storage + API (GET / PUT / DELETE
 * /api/cast), upload validation, file replacement and deletion, isolation between accounts, and the
 * host's cast in JoinLookup / host + display views — live re-broadcast after a save, kept across a
 * server restart.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Socket } from 'socket.io-client';
import { ApiClient, connectSocket, createUserDirect, emitAck, insertPublishedQuiz, sleep, snapQuestion, startTestServer, waitFor, type TestServer } from './helpers.ts';
import { createApp, type RunningApp } from '../server/app.ts';
import { all, one, run } from '../server/db/db.ts';
import { MEDIA_KEY_RE } from '../shared/constants.ts';
import { CAST_NAME_MAX, DEFAULT_CAST, DEFAULT_CAST_CROP, type CastCrop, type CastMemberEditable, type CastMemberView } from '../shared/cast.ts';
import type { ApiErrorBody, DisplayView, GameView, HostView, JoinLookup, PlayerView, SessionCreated, SessionStateMessage } from '../shared/types.ts';

// ---------------------------------------------------------------------------
// Tiny but structurally valid image headers (the server reads headers only)
// ---------------------------------------------------------------------------

let uniq = 0;
/** PNG header (IHDR) of the given size; each call's bytes differ so stored files are distinguishable. */
function png(width: number, height: number): Buffer {
  const b = Buffer.alloc(49);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  b[24] = 8;
  b[25] = 6;
  b.writeUInt32BE(0, 33);
  b.write('IEND', 37, 'latin1');
  b.writeUInt32BE(++uniq, 45);
  return b;
}

function jpeg(width: number, height: number): Buffer {
  const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff, width & 0xff, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01];
  return Buffer.from([0xff, 0xd8, ...sof, 0xff, 0xd9, (++uniq) & 0xff]);
}

function webp(width: number, height: number): Buffer {
  const p = Buffer.alloc(10);
  p.writeUIntLE(width - 1, 4, 3);
  p.writeUIntLE(height - 1, 7, 3);
  const head = Buffer.alloc(20);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(12 + p.length, 4);
  head.write('WEBP', 8, 'latin1');
  head.write('VP8X', 12, 'latin1');
  head.writeUInt32LE(p.length, 16);
  return Buffer.concat([head, p, Buffer.from([(++uniq) & 0xff])]);
}

function gif(width: number, height: number): Buffer {
  const b = Buffer.alloc(14);
  b.write('GIF89a', 0, 'latin1');
  b.writeUInt16LE(width, 6);
  b.writeUInt16LE(height, 8);
  b[13] = 0x3b;
  return b;
}

const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>');
const head512 = () => png(512, 512);
const photo = () => jpeg(800, 1000);
const CROP: CastCrop = { zoom: 1.4, x: -12.5, y: 30, rotation: -3 };

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const cleanups: (() => Promise<void> | void)[] = [];
const sockets: Socket[] = [];

afterEach(async () => {
  for (const s of sockets.splice(0)) s.close();
  for (const c of cleanups.splice(0).reverse()) await c();
});

function client(baseUrl: string, cookie = ''): ApiClient {
  const api = new ApiClient(baseUrl);
  api.cookie = cookie;
  return api;
}

/** A server with two accounts (Alice, Bob) and Alice's published quiz. */
async function world(overrides: Parameters<typeof startTestServer>[0] = {}) {
  const srv = await startTestServer(overrides);
  cleanups.push(() => srv.close());
  const db = srv.app.ctx.db;
  const alice = createUserDirect(db, 'alice@x.test', 'Alice');
  const bob = createUserDirect(db, 'bob@x.test', 'Bob');
  const quiz = insertPublishedQuiz(db, alice.userId, [snapQuestion('single'), snapQuestion('truefalse')], 'Holiday Rally');
  return { srv, db, alice, bob, quiz, aliceApi: client(srv.baseUrl, alice.cookie), bobApi: client(srv.baseUrl, bob.cookie), anon: client(srv.baseUrl) };
}

interface CastParts {
  source?: Buffer;
  head?: Buffer;
  meta?: unknown;
  /** Raw text for the meta field(s) (malformed JSON, or sent twice). */
  rawMeta?: string[];
  /** Files under other field names. */
  extra?: Record<string, Buffer>;
}

type CastPutResponse = { member: CastMemberEditable } & ApiErrorBody;

function putCast(api: ApiClient, slot: string | number, parts: CastParts, opts: { csrf?: boolean } = {}) {
  const form = new FormData();
  const file = (buf: Buffer, type: string) => new Blob([new Uint8Array(buf)], { type });
  if (parts.source) form.append('source', file(parts.source, 'image/jpeg'), 'photo.jpg');
  if (parts.head) form.append('head', file(parts.head, 'image/png'), 'head.png');
  if (parts.meta !== undefined) form.append('meta', JSON.stringify(parts.meta));
  for (const raw of parts.rawMeta ?? []) form.append('meta', raw);
  for (const [name, buf] of Object.entries(parts.extra ?? {})) form.append(name, file(buf, 'image/png'), `${name}.png`);
  return api.request<CastPutResponse>('PUT', `/api/cast/${slot}`, undefined, { form, csrf: opts.csrf });
}

const getCast = async (api: ApiClient) => (await api.get<{ cast: CastMemberEditable[] }>('/api/cast')).body.cast;
const keyOf = (url: string | null): string => {
  expect(url).toMatch(/^\/media\//);
  return url!.slice('/media/'.length);
};
const exists = (srv: TestServer, url: string | null) => srv.app.ctx.storage.resolve(keyOf(url)) !== null;
const uploadsIn = (srv: TestServer) => fs.readdirSync(path.join(srv.tmpDir, 'uploads')).sort();
const defaultEditable = (slot: 1 | 2): CastMemberEditable => ({
  ...DEFAULT_CAST[slot - 1],
  sourceUrl: null,
  crop: DEFAULT_CAST_CROP,
  removeBackground: true,
  updatedAt: null,
});
const publicView = (m: CastMemberEditable): CastMemberView => ({ slot: m.slot, name: m.name, costume: m.costume, headUrl: m.headUrl });

async function gameSocket(baseUrl: string, cookie?: string): Promise<Socket> {
  const s = await connectSocket(baseUrl, '/game', cookie);
  sockets.push(s);
  return s;
}

/** Emit `event` and resolve with the first session_state view that follows (listener armed first). */
async function viewAfter<V extends GameView>(socket: Socket, event: string, payload: unknown): Promise<{ ack: any; view: V }> {
  const next = waitFor<SessionStateMessage<V>>(socket, 'session_state');
  const ack = await emitAck(socket, event, payload);
  expect(ack).toMatchObject({ ok: true });
  return { ack, view: (await next).view };
}

// ---------------------------------------------------------------------------
// GET /api/cast
// ---------------------------------------------------------------------------

describe('GET /api/cast', () => {
  it('returns both default slots for a new account (santa + elf, no photos); signed out → 401', async () => {
    const w = await world();
    const res = await w.aliceApi.get<{ cast: CastMemberEditable[] }>('/api/cast');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.body.cast).toEqual([defaultEditable(1), defaultEditable(2)]);
    expect((await w.anon.get('/api/cast')).status).toBe(401);
  });

  it('a damaged stored crop falls back to the default crop instead of failing', async () => {
    const w = await world();
    run(w.db, `INSERT INTO cast_members (user_id, slot, name, costume, crop, updated_at) VALUES (?, 2, 'Bea', 'santa', 'not json', 5)`, w.alice.userId);
    run(w.db, `INSERT INTO cast_members (user_id, slot, name, costume, crop, updated_at) VALUES (?, 1, '', 'elf', '{"zoom":99,"x":"a"}', 6)`, w.alice.userId);
    const cast = await getCast(w.aliceApi);
    expect(cast[1]).toMatchObject({ slot: 2, name: 'Bea', costume: 'santa', crop: DEFAULT_CAST_CROP, updatedAt: 5 });
    expect(cast[0]).toMatchObject({ slot: 1, costume: 'elf', crop: { zoom: 6, x: 0, y: 0, rotation: 0 } }); // clamped / defaulted
  });
});

// ---------------------------------------------------------------------------
// PUT /api/cast/:slot
// ---------------------------------------------------------------------------

describe('PUT /api/cast/:slot', () => {
  it('saves photo + rendered head + settings, serves the head, and GET returns it', async () => {
    const w = await world();
    const source = photo();
    const head = head512();
    const res = await putCast(w.aliceApi, 1, {
      source,
      head,
      meta: { name: '  Santa\u200b   Vince \n', costume: 'santa', crop: CROP, removeBackground: true },
    });
    expect(res.status).toBe(200);
    const m = res.body.member;
    expect(m).toMatchObject({ slot: 1, name: 'Santa Vince', costume: 'santa', crop: CROP, removeBackground: true });
    expect(typeof m.updatedAt).toBe('number');
    expect(keyOf(m.headUrl)).toMatch(MEDIA_KEY_RE);
    expect(m.headUrl).toMatch(/\.png$/);
    expect(m.sourceUrl).toMatch(/\.jpg$/); // extension from the magic bytes
    expect(exists(w.srv, m.headUrl) && exists(w.srv, m.sourceUrl)).toBe(true);

    const served = await fetch(w.srv.baseUrl + m.headUrl);
    expect(served.status).toBe(200);
    expect(served.headers.get('content-type')).toBe('image/png');
    expect(served.headers.get('x-content-type-options')).toBe('nosniff');
    // Faces are cached briefly and privately (they can be replaced or reset), unlike quiz images.
    expect(keyOf(m.headUrl)).toMatch(/^cast-/);
    expect(served.headers.get('cache-control')).toBe('private, max-age=600');
    expect(Buffer.from(await served.arrayBuffer()).equals(head)).toBe(true);
    const servedSource = await fetch(w.srv.baseUrl + m.sourceUrl);
    expect(Buffer.from(await servedSource.arrayBuffer()).equals(source)).toBe(true);

    expect(await getCast(w.aliceApi)).toEqual([m, defaultEditable(2)]);
    expect(one(w.db, 'SELECT name, costume, source_key, head_key, crop, remove_background FROM cast_members WHERE user_id = ? AND slot = 1', w.alice.userId)).toEqual({
      name: 'Santa Vince',
      costume: 'santa',
      source_key: keyOf(m.sourceUrl),
      head_key: keyOf(m.headUrl),
      crop: JSON.stringify(CROP),
      remove_background: 1,
    });

    // Slot 2 independently: a WebP photo, 256 px head (the smallest allowed), background kept.
    const two = await putCast(w.aliceApi, 2, { source: webp(640, 480), head: png(256, 256), meta: { name: 'Bea', costume: 'elf', crop: DEFAULT_CAST_CROP, removeBackground: false } });
    expect(two.status).toBe(200);
    expect(two.body.member).toMatchObject({ slot: 2, name: 'Bea', costume: 'elf', removeBackground: false });
    expect(two.body.member.sourceUrl).toMatch(/\.webp$/);
    expect((await getCast(w.aliceApi)).map((c) => c.name)).toEqual(['Santa Vince', 'Bea']);
    expect((await putCast(w.aliceApi, 2, { head: png(1024, 1024) })).status).toBe(200); // the largest allowed
  });

  it('a new photo replaces (and deletes) the old files; head-only and settings-only updates keep the rest', async () => {
    const w = await world();
    const first = (await putCast(w.aliceApi, 1, { source: photo(), head: head512(), meta: { name: 'Vince', crop: CROP } })).body.member;

    // New photo + head + crop: both old files are gone, the new ones are stored.
    const second = (await putCast(w.aliceApi, 1, { source: png(900, 900), head: head512(), meta: { crop: { ...CROP, zoom: 2 } } })).body.member;
    expect(second).toMatchObject({ name: 'Vince', crop: { ...CROP, zoom: 2 } }); // name kept (merged)
    expect(second.sourceUrl).not.toBe(first.sourceUrl);
    expect(second.headUrl).not.toBe(first.headUrl);
    expect(exists(w.srv, first.sourceUrl) || exists(w.srv, first.headUrl)).toBe(false);
    expect(exists(w.srv, second.sourceUrl) && exists(w.srv, second.headUrl)).toBe(true);

    // Head only (e.g. re-rendered with the same crop): only the head is replaced.
    const third = (await putCast(w.aliceApi, 1, { head: head512() })).body.member;
    expect(third.sourceUrl).toBe(second.sourceUrl);
    expect(third.headUrl).not.toBe(second.headUrl);
    expect(exists(w.srv, second.headUrl)).toBe(false);

    // Settings only, with the unchanged crop the editor always sends back: no files needed or touched.
    const fourth = await putCast(w.aliceApi, 1, { meta: { name: 'Santa V', costume: 'elf', crop: third.crop, removeBackground: true } });
    expect(fourth.status).toBe(200);
    expect(fourth.body.member).toMatchObject({ name: 'Santa V', costume: 'elf', sourceUrl: third.sourceUrl, headUrl: third.headUrl });
    // ...also as a plain JSON body.
    const json = await w.aliceApi.put<CastPutResponse>('/api/cast/1', { name: 'Comet' });
    expect(json.status).toBe(200);
    expect(json.body.member).toMatchObject({ name: 'Comet', costume: 'elf', headUrl: third.headUrl });

    expect(uploadsIn(w.srv)).toEqual([keyOf(third.sourceUrl), keyOf(third.headUrl)].sort());
  });

  it('a settings-only save on an empty slot keeps the cartoon face (no files)', async () => {
    const w = await world();
    const res = await putCast(w.aliceApi, 2, { meta: { name: 'Elfie' } });
    expect(res.status).toBe(200);
    expect(res.body.member).toMatchObject({ slot: 2, name: 'Elfie', costume: 'elf', headUrl: null, sourceUrl: null, crop: DEFAULT_CAST_CROP });
  });

  it('rejects invalid uploads and settings with clear codes, storing nothing', async () => {
    const w = await world();
    const cases: [string, CastParts, string][] = [
      ['head as JPEG', { head: jpeg(512, 512) }, 'head_not_png'],
      ['head as SVG', { head: SVG }, 'head_not_png'],
      ['non-square head', { head: png(512, 500) }, 'head_not_square'],
      ['head too small', { head: png(128, 128) }, 'head_wrong_size'],
      ['head too large', { head: png(2048, 2048) }, 'head_wrong_size'],
      ['damaged head', { head: png(512, 512).subarray(0, 12) }, 'invalid_image'],
      ['SVG photo', { source: SVG, head: head512() }, 'unsupported_type'],
      ['GIF photo', { source: gif(400, 400), head: head512() }, 'unsupported_type'],
      ['text named .jpg', { source: Buffer.from('definitely not an image at all'), head: head512() }, 'unsupported_type'],
      ['photo over 6000 px', { source: png(7000, 10), head: head512() }, 'invalid_dimensions'],
      ['zero-size photo', { source: png(0, 10), head: head512() }, 'invalid_dimensions'],
      ['damaged photo', { source: Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02]), head: head512() }, 'invalid_image'],
      ['photo without head', { source: photo() }, 'head_required'],
      ['crop change without head', { meta: { crop: CROP } }, 'head_required'],
      ['zoom too small', { head: head512(), meta: { crop: { ...CROP, zoom: 0.1 } } }, 'invalid_meta'],
      ['zoom too large', { head: head512(), meta: { crop: { ...CROP, zoom: 7 } } }, 'invalid_meta'],
      ['x out of range', { head: head512(), meta: { crop: { ...CROP, x: 2000 } } }, 'invalid_meta'],
      ['y out of range', { head: head512(), meta: { crop: { ...CROP, y: -1600 } } }, 'invalid_meta'],
      ['rotation out of range', { head: head512(), meta: { crop: { ...CROP, rotation: 90 } } }, 'invalid_meta'],
      ['non-numeric zoom', { head: head512(), meta: { crop: { ...CROP, zoom: 'big' } } }, 'invalid_meta'],
      ['incomplete crop', { head: head512(), meta: { crop: { zoom: 1 } } }, 'invalid_meta'],
      ['name too long', { meta: { name: 'x'.repeat(CAST_NAME_MAX + 1) } }, 'invalid_meta'],
      ['unknown costume', { meta: { costume: 'reindeer' } }, 'invalid_meta'],
      ['non-boolean removeBackground', { meta: { removeBackground: 'yes' } }, 'invalid_meta'],
      ['meta not JSON', { rawMeta: ['{name: Vince'] }, 'invalid_meta'],
      ['meta sent twice', { rawMeta: ['{}', '{}'] }, 'invalid_meta'],
      ['nothing at all', {}, 'empty_update'],
      ['empty meta', { meta: {} }, 'empty_update'],
      ['file under an unknown field', { head: head512(), extra: { photo: photo() } }, 'upload_invalid'],
    ];
    for (const [label, parts, code] of cases) {
      const res = await putCast(w.aliceApi, 1, parts);
      expect(res.status, label).toBe(400);
      expect(res.body.error.code, label).toBe(code);
    }
    // Clear field details for settings errors.
    const bad = await putCast(w.aliceApi, 1, { head: head512(), meta: { crop: { ...CROP, rotation: 90 } } });
    expect(bad.body.error.details).toEqual([expect.objectContaining({ path: 'crop.rotation' })]);

    expect(await getCast(w.aliceApi)).toEqual([defaultEditable(1), defaultEditable(2)]);
    expect(all(w.db, 'SELECT * FROM cast_members')).toEqual([]);
    expect(uploadsIn(w.srv)).toEqual([]);
  });

  it('cleans names (invisible characters, whitespace) before the length check', async () => {
    const w = await world();
    const exact = '  ' + 'ab'.repeat(CAST_NAME_MAX / 2) + ' \u200b\u0007 ';
    const res = await putCast(w.aliceApi, 1, { meta: { name: exact } });
    expect(res.status).toBe(200);
    expect(res.body.member.name).toBe('ab'.repeat(CAST_NAME_MAX / 2));
    expect((await putCast(w.aliceApi, 1, { meta: { name: '   ' } })).body.member.name).toBe('');
  });

  it('unknown slots are 404; signed out 401; a missing CSRF header 403', async () => {
    const w = await world();
    for (const slot of ['0', '3', 'abc', '1.0', '01']) {
      expect((await putCast(w.aliceApi, slot, { head: head512() })).status, `PUT ${slot}`).toBe(404);
      expect((await w.aliceApi.delete(`/api/cast/${slot}`)).status, `DELETE ${slot}`).toBe(404);
    }
    expect((await putCast(w.anon, 1, { head: head512() })).status).toBe(401);
    expect((await w.anon.delete('/api/cast/1')).status).toBe(401);
    expect((await putCast(w.aliceApi, 1, { head: head512() }, { csrf: false })).status).toBe(403);
    expect((await w.aliceApi.request('DELETE', '/api/cast/1', undefined, { csrf: false })).status).toBe(403);
    expect(uploadsIn(w.srv)).toEqual([]);
  });

  it('refuses photos and heads above MAX_UPLOAD_BYTES with 413', async () => {
    const w = await world({ maxUploadBytes: 2000 });
    const big = Buffer.concat([jpeg(100, 100), Buffer.alloc(4000)]);
    const res = await putCast(w.aliceApi, 1, { source: big, head: head512() });
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('upload_invalid');
    const bigHead = await putCast(w.aliceApi, 1, { head: Buffer.concat([head512(), Buffer.alloc(4000)]) });
    expect(bigHead.status).toBe(413);
    expect(uploadsIn(w.srv)).toEqual([]);
    expect((await putCast(w.aliceApi, 1, { source: photo(), head: head512() })).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// DELETE /api/cast/:slot
// ---------------------------------------------------------------------------

describe('DELETE /api/cast/:slot', () => {
  it('resets the slot to its defaults and deletes its files; the other slot is untouched', async () => {
    const w = await world();
    const one1 = (await putCast(w.aliceApi, 1, { source: photo(), head: head512(), meta: { name: 'Vince', costume: 'elf' } })).body.member;
    const two = (await putCast(w.aliceApi, 2, { source: photo(), head: head512(), meta: { name: 'Bea' } })).body.member;

    const res = await w.aliceApi.delete<{ member: CastMemberEditable }>('/api/cast/1');
    expect(res.status).toBe(200);
    expect(res.body.member).toEqual(defaultEditable(1));
    expect(exists(w.srv, one1.sourceUrl) || exists(w.srv, one1.headUrl)).toBe(false);
    expect(exists(w.srv, two.sourceUrl) && exists(w.srv, two.headUrl)).toBe(true);
    expect(await getCast(w.aliceApi)).toEqual([defaultEditable(1), two]);

    // Resetting an empty slot is a harmless no-op.
    expect((await w.aliceApi.delete('/api/cast/1')).body.member).toEqual(defaultEditable(1));
    expect(uploadsIn(w.srv)).toEqual([keyOf(two.sourceUrl), keyOf(two.headUrl)].sort());
  });
});

// ---------------------------------------------------------------------------
// Accounts are isolated
// ---------------------------------------------------------------------------

describe('cast ownership', () => {
  it("each account has its own cast: nobody can read or change someone else's", async () => {
    const w = await world();
    const a1 = (await putCast(w.aliceApi, 1, { source: photo(), head: head512(), meta: { name: 'Vince' } })).body.member;
    const a2 = (await putCast(w.aliceApi, 2, { source: photo(), head: head512(), meta: { name: 'Bea' } })).body.member;

    expect(await getCast(w.bobApi)).toEqual([defaultEditable(1), defaultEditable(2)]);
    const b1 = (await putCast(w.bobApi, 1, { source: photo(), head: head512(), meta: { name: 'Bob' } })).body.member;
    expect((await w.bobApi.delete('/api/cast/2')).status).toBe(200);
    expect(await getCast(w.aliceApi)).toEqual([a1, a2]);
    expect(await getCast(w.bobApi)).toEqual([b1, defaultEditable(2)]);
    expect([a1, a2].every((m) => exists(w.srv, m.sourceUrl) && exists(w.srv, m.headUrl))).toBe(true);

    // There is no per-user route to address someone else's cast.
    expect((await putCast(w.bobApi, w.alice.userId, { head: head512() })).status).toBe(404);
    expect((await w.bobApi.get(`/api/cast/${w.alice.userId}`)).status).toBe(404);
    // (A request after the early-rejected upload also lets the keep-alive connection go idle, so the
    // test server closes at once instead of waiting for the keep-alive timeout.)
    expect((await w.bobApi.get('/api/cast/1')).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// The host's cast in game views
// ---------------------------------------------------------------------------

describe('cast in game views', () => {
  it("JoinLookup and host + display views carry the session HOST's cast (public fields only); player views none", async () => {
    const w = await world();
    const a1 = (await putCast(w.aliceApi, 1, { source: photo(), head: head512(), meta: { name: 'Vince', crop: CROP } })).body.member;
    const a2 = (await putCast(w.aliceApi, 2, { meta: { name: 'Bea', costume: 'santa' } })).body.member;
    const expected: CastMemberView[] = [publicView(a1), publicView(a2)];
    expect(expected[1]).toEqual({ slot: 2, name: 'Bea', costume: 'santa', headUrl: null });

    const game = (await w.aliceApi.post<SessionCreated>(`/api/quizzes/${w.quiz.quizId}/sessions`, { theme: 'christmas' })).body;
    const lookup = (await w.anon.get<JoinLookup>(`/api/join/${game.pin}`)).body;
    expect(lookup.cast).toEqual(expected);

    const host = await viewAfter<HostView>(await gameSocket(w.srv.baseUrl, w.alice.cookie), 'host:attach', { sessionId: game.sessionId });
    expect(host.view.cast).toEqual(expected);
    const display = await viewAfter<DisplayView>(await gameSocket(w.srv.baseUrl), 'display:attach', { sessionId: game.sessionId });
    expect(display.view.cast).toEqual(expected);
    const player = await viewAfter<PlayerView>(await gameSocket(w.srv.baseUrl), 'player:join', { pin: game.pin, nickname: 'Comet' });
    expect(player.view).not.toHaveProperty('cast');

    // The re-edit data (photo, crop) never reaches players or the projector.
    for (const payload of [lookup, host.view, display.view, player.view]) {
      const json = JSON.stringify(payload);
      expect(json).not.toContain(keyOf(a1.sourceUrl));
      expect(json).not.toMatch(/sourceUrl|"crop"|removeBackground/);
    }
  });

  it('a Classic game never shows the cast, so it sends the default cartoon cast instead of the host photos', async () => {
    const w = await world();
    const a1 = (await putCast(w.aliceApi, 1, { source: photo(), head: head512(), meta: { name: 'Vince', crop: CROP } })).body.member;
    expect(a1.headUrl).not.toBeNull();
    const game = (await w.aliceApi.post<SessionCreated>(`/api/quizzes/${w.quiz.quizId}/sessions`, { theme: 'classic' })).body;
    const lookup = (await w.anon.get<JoinLookup>(`/api/join/${game.pin}`)).body;
    expect(lookup.theme).toBe('classic');
    expect(lookup.cast).toEqual([...DEFAULT_CAST]);
    const host = await viewAfter<HostView>(await gameSocket(w.srv.baseUrl, w.alice.cookie), 'host:attach', { sessionId: game.sessionId });
    expect(host.view.cast).toEqual([...DEFAULT_CAST]);
    const display = await viewAfter<DisplayView>(await gameSocket(w.srv.baseUrl), 'display:attach', { sessionId: game.sessionId });
    expect(display.view.cast).toEqual([...DEFAULT_CAST]);
    for (const payload of [lookup, host.view, display.view]) expect(JSON.stringify(payload)).not.toContain(keyOf(a1.headUrl));
  });

  it("a co-host's game shows the co-host's cast, not the quiz owner's", async () => {
    const w = await world();
    run(w.db, `INSERT INTO quiz_collaborators (quiz_id, user_id, role, added_by, created_at) VALUES (?, ?, 'host', ?, ?)`, w.quiz.quizId, w.bob.userId, w.alice.userId, Date.now());
    await putCast(w.aliceApi, 1, { source: photo(), head: head512(), meta: { name: 'Owner' } });
    const b2 = (await putCast(w.bobApi, 2, { head: head512(), meta: { name: 'CoHost' } })).body.member;
    const game = (await w.bobApi.post<SessionCreated>(`/api/quizzes/${w.quiz.quizId}/sessions`, { theme: 'christmas' })).body;
    expect((await w.anon.get<JoinLookup>(`/api/join/${game.pin}`)).body.cast).toEqual([DEFAULT_CAST[0], publicView(b2)]);
  });

  it('saving or resetting the cast re-broadcasts to the host and display of open games right away', async () => {
    const w = await world();
    const game = (await w.aliceApi.post<SessionCreated>(`/api/quizzes/${w.quiz.quizId}/sessions`, { theme: 'christmas' })).body;
    const hostSock = await gameSocket(w.srv.baseUrl, w.alice.cookie);
    expect((await viewAfter<HostView>(hostSock, 'host:attach', { sessionId: game.sessionId })).view.cast).toEqual(DEFAULT_CAST);
    const displaySock = await gameSocket(w.srv.baseUrl);
    await viewAfter<DisplayView>(displaySock, 'display:attach', { sessionId: game.sessionId });
    const playerSock = await gameSocket(w.srv.baseUrl);
    await viewAfter<PlayerView>(playerSock, 'player:join', { pin: game.pin, nickname: 'Comet' });
    let playerMessages = 0;
    playerSock.on('session_state', () => playerMessages++);

    // Bob's game (another host) must not be touched by Alice's edits.
    const bobQuiz = insertPublishedQuiz(w.db, w.bob.userId, [snapQuestion('single')], 'Bob quiz');
    const bobGame = (await w.bobApi.post<SessionCreated>(`/api/quizzes/${bobQuiz.quizId}/sessions`, { theme: 'christmas' })).body;

    /** The next session_state on `sock` whose cast matches `pred`. */
    const castUpdate = <V extends HostView | DisplayView>(sock: Socket, pred: (cast: CastMemberView[]) => boolean) =>
      waitFor<SessionStateMessage<V>>(sock, 'session_state', (m) => pred(m.view.cast));
    const hasHead = (cast: CastMemberView[]) => cast[0].headUrl !== null;
    let hostUpdate = castUpdate<HostView>(hostSock, hasHead);
    let displayUpdate = castUpdate<DisplayView>(displaySock, hasHead);
    const saved = (await putCast(w.aliceApi, 1, { source: photo(), head: head512(), meta: { name: 'Vince' } })).body.member;
    const [hostMsg, displayMsg] = await Promise.all([hostUpdate, displayUpdate]);
    expect(hostMsg.view.cast).toEqual([publicView(saved), DEFAULT_CAST[1]]);
    expect(hostMsg.view.phase).toBe('LOBBY');
    expect(hostMsg.event).toBe('roster_updated');
    expect(hostMsg.view.roster.map((p) => p.nickname)).toEqual(['Comet']);
    expect(displayMsg.view.cast).toEqual([publicView(saved), DEFAULT_CAST[1]]);
    expect((await w.anon.get<JoinLookup>(`/api/join/${game.pin}`)).body.cast[0]).toEqual(publicView(saved));
    expect(w.srv.app.ctx.games.get(bobGame.sessionId)!.cast).toEqual(DEFAULT_CAST);

    // A rename (settings only) is pushed too.
    hostUpdate = castUpdate<HostView>(hostSock, (c) => c[0].name === 'Santa Vince');
    await putCast(w.aliceApi, 1, { meta: { name: 'Santa Vince' } });
    await hostUpdate;

    // Resetting the slot brings the cartoon face back.
    hostUpdate = castUpdate<HostView>(hostSock, (c) => c[0].headUrl === null);
    displayUpdate = castUpdate<DisplayView>(displaySock, (c) => c[0].headUrl === null);
    await w.aliceApi.delete('/api/cast/1');
    expect((await hostUpdate).view.cast).toEqual(DEFAULT_CAST);
    await displayUpdate;

    await sleep(100);
    expect(playerMessages).toBe(0); // players' views carry no cast: nothing is pushed to phones
  });

  it('restart keeps the cast: files, GET /api/cast, JoinLookup and the restored lobby', async () => {
    const srv = await startTestServer();
    let srvClosed = false;
    cleanups.push(async () => {
      if (!srvClosed) await srv.close();
    });
    const db = srv.app.ctx.db;
    const alice = createUserDirect(db, 'alice@x.test', 'Alice');
    const quiz = insertPublishedQuiz(db, alice.userId, [snapQuestion('single')], 'Holiday Rally');
    const api = client(srv.baseUrl, alice.cookie);
    const a1 = (await putCast(api, 1, { source: photo(), head: head512(), meta: { name: 'Vince', crop: CROP } })).body.member;
    const a2 = (await putCast(api, 2, { source: webp(300, 400), head: head512(), meta: { name: 'Bea', removeBackground: false } })).body.member;
    const game = (await api.post<SessionCreated>(`/api/quizzes/${quiz.quizId}/sessions`, { theme: 'christmas' })).body;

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
      cookieSecure: false,
      signupCode: '',
      clientIpHeader: '',
      defaultTheme: 'auto',
      port: 0,
    });
    cleanups.push(() => app2.close());
    const baseUrl = `http://127.0.0.1:${await app2.listen(0)}`;
    const api2 = client(baseUrl, alice.cookie);

    expect(await getCast(api2)).toEqual([a1, a2]);
    for (const url of [a1.headUrl, a1.sourceUrl, a2.headUrl, a2.sourceUrl]) expect((await fetch(baseUrl + url)).status).toBe(200);
    const expected = [publicView(a1), publicView(a2)];
    expect((await client(baseUrl).get<JoinLookup>(`/api/join/${game.pin}`)).body.cast).toEqual(expected);
    const host = await viewAfter<HostView>(await gameSocket(baseUrl, alice.cookie), 'host:attach', { sessionId: game.sessionId });
    expect(host.view).toMatchObject({ phase: 'LOBBY', theme: 'christmas', cast: expected });
  });
});

// ---------------------------------------------------------------------------
// Rate limit (last: enabling rate limits is process-wide)
// ---------------------------------------------------------------------------

describe('rate limit', () => {
  it('cast writes are limited per user (30 per 10 minutes)', async () => {
    const w = await world({ disableRateLimit: false });
    for (let i = 0; i < 30; i++) expect((await w.aliceApi.delete('/api/cast/1')).status).toBe(200);
    const limited = await putCast(w.aliceApi, 1, { head: head512() });
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('rate_limited');
    expect((await w.aliceApi.get('/api/cast')).status).toBe(200); // reading is not limited
    expect((await w.bobApi.delete('/api/cast/1')).status).toBe(200); // per user
    expect(uploadsIn(w.srv)).toEqual([]);
  });
});
