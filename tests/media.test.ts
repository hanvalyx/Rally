import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { all, one } from '../server/db/db.ts';
import { detectImageFormat, inspectImage, newMediaKey } from '../server/media/image.ts';
import { MEDIA_KEY_RE } from '../shared/constants.ts';
import type { ApiErrorBody, MediaUploadResult, PublicConfig, Question, QuizDraft } from '../shared/types.ts';
import { ApiClient, PNG_1x1, startTestServer, type TestServer } from './helpers.ts';

// ---------------------------------------------------------------------------
// Tiny but structurally valid image headers
// ---------------------------------------------------------------------------

function png(width: number, height: number): Buffer {
  const b = Buffer.alloc(45);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  b[24] = 8; // bit depth
  b[25] = 6; // RGBA
  // 26..28 compression/filter/interlace = 0, 29..32 CRC (not verified)
  b.writeUInt32BE(0, 33);
  b.write('IEND', 37, 'latin1');
  return b;
}

function jpeg(width: number, height: number, opts: { sof?: number; fill?: boolean } = {}): Buffer {
  const app0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00];
  const dqt = [0xff, 0xdb, 0x00, 0x04, 0x00, 0x00]; // short, arbitrary segment to skip over
  const sof = [
    ...(opts.fill ? [0xff, 0xff] : []),
    0xff,
    opts.sof ?? 0xc0,
    0x00,
    0x11,
    0x08,
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x03,
    0x01,
    0x22,
    0x00,
    0x02,
    0x11,
    0x01,
    0x03,
    0x11,
    0x01,
  ];
  return Buffer.from([0xff, 0xd8, ...app0, ...dqt, ...sof, 0xff, 0xd9]);
}

function gif(width: number, height: number): Buffer {
  const b = Buffer.alloc(14);
  b.write('GIF89a', 0, 'latin1');
  b.writeUInt16LE(width, 6);
  b.writeUInt16LE(height, 8);
  b[13] = 0x3b; // trailer
  return b;
}

function riff(fourcc: string, payload: Buffer): Buffer {
  const head = Buffer.alloc(20);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(12 + payload.length, 4);
  head.write('WEBP', 8, 'latin1');
  head.write(fourcc, 12, 'latin1');
  head.writeUInt32LE(payload.length, 16);
  return Buffer.concat([head, payload]);
}

function webpVP8X(width: number, height: number): Buffer {
  const p = Buffer.alloc(10);
  p.writeUIntLE(width - 1, 4, 3);
  p.writeUIntLE(height - 1, 7, 3);
  return riff('VP8X', p);
}

function webpVP8(width: number, height: number): Buffer {
  const p = Buffer.alloc(10);
  p[3] = 0x9d;
  p[4] = 0x01;
  p[5] = 0x2a;
  p.writeUInt16LE(width & 0x3fff, 6);
  p.writeUInt16LE(height & 0x3fff, 8);
  return riff('VP8 ', p);
}

function webpVP8L(width: number, height: number): Buffer {
  const p = Buffer.alloc(5);
  p[0] = 0x2f;
  p.writeUInt32LE(((width - 1) | ((height - 1) << 14)) >>> 0, 1);
  return riff('VP8L', p);
}

const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>');

// ---------------------------------------------------------------------------
// Unit: header parsing
// ---------------------------------------------------------------------------

describe('image header parsing', () => {
  it('detects formats by magic bytes and reads dimensions', () => {
    expect(inspectImage(PNG_1x1)).toEqual({ ext: 'png', mime: 'image/png', width: 1, height: 1 });
    expect(inspectImage(png(640, 480))).toMatchObject({ ext: 'png', width: 640, height: 480 });
    expect(inspectImage(jpeg(1024, 768))).toEqual({ ext: 'jpg', mime: 'image/jpeg', width: 1024, height: 768 });
    expect(inspectImage(jpeg(300, 200, { sof: 0xc2, fill: true }))).toMatchObject({ width: 300, height: 200 }); // progressive + fill bytes
    expect(inspectImage(gif(320, 240))).toEqual({ ext: 'gif', mime: 'image/gif', width: 320, height: 240 });
    expect(inspectImage(webpVP8X(5000, 3000))).toEqual({ ext: 'webp', mime: 'image/webp', width: 5000, height: 3000 });
    expect(inspectImage(webpVP8(400, 300))).toMatchObject({ ext: 'webp', width: 400, height: 300 });
    expect(inspectImage(webpVP8L(123, 456))).toMatchObject({ ext: 'webp', width: 123, height: 456 });
  });

  it('rejects unsupported or malformed data', () => {
    expect(detectImageFormat(SVG)).toBeNull();
    expect(detectImageFormat(Buffer.from('hello world, definitely not a png'))).toBeNull();
    expect(detectImageFormat(Buffer.alloc(0))).toBeNull();
    expect(detectImageFormat(Buffer.from('BM\x00\x00'))).toBeNull(); // BMP
    expect(inspectImage(PNG_1x1.subarray(0, 12))).toBeNull(); // truncated before IHDR
    expect(inspectImage(Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02]))).toBeNull(); // SOS before SOF
    expect(inspectImage(riff('VP8 ', Buffer.alloc(10)))).toBeNull(); // missing VP8 start code
  });

  it('generates keys matching MEDIA_KEY_RE', () => {
    const key = newMediaKey('webp');
    expect(key).toMatch(MEDIA_KEY_RE);
    expect(key.split('.')[0].length).toBeGreaterThanOrEqual(22);
  });
});

// ---------------------------------------------------------------------------
// Integration: upload + serve
// ---------------------------------------------------------------------------

let srv: TestServer;
let alice: ApiClient;
let bob: ApiClient;
let quiz: QuizDraft;
let otherQuiz: QuizDraft;

async function upload(api: ApiClient, quizId: string, data: Buffer, name = 'image.png', type = 'image/png', field = 'file') {
  const form = new FormData();
  form.append(field, new Blob([new Uint8Array(data)], { type }), name);
  // Body is either the success payload or an error body; the intersection keeps assertions terse.
  return api.request<MediaUploadResult & ApiErrorBody>('POST', `/api/quizzes/${quizId}/media`, undefined, { form });
}

function putBody(q: Question, overrides: Record<string, unknown> = {}) {
  const { id: _id, revision, position: _p, updatedAt: _u, updatedBy: _b, ...content } = q;
  return { ...content, baseRevision: revision, ...overrides };
}

beforeAll(async () => {
  srv = await startTestServer();
  alice = new ApiClient(srv.baseUrl);
  bob = new ApiClient(srv.baseUrl);
  await alice.register('alice@example.test', 'password123', 'Alice');
  await bob.register('bob@example.test', 'password123', 'Bob');
  quiz = (await alice.post('/api/quizzes', { title: 'Pictures' })).body.quiz;
  otherQuiz = (await alice.post('/api/quizzes', { title: 'Other' })).body.quiz;
});

afterAll(async () => {
  await srv.close();
});

describe('media upload', () => {
  const cases: [string, Buffer, string, string, number, number][] = [
    ['PNG', png(640, 480), 'image/png', 'png', 640, 480],
    ['JPEG', jpeg(1024, 768), 'image/jpeg', 'jpg', 1024, 768],
    ['GIF', gif(320, 240), 'image/gif', 'gif', 320, 240],
    ['WebP', webpVP8X(800, 600), 'image/webp', 'webp', 800, 600],
  ];

  for (const [label, data, mime, ext, width, height] of cases) {
    it(`accepts ${label} with the right dimensions`, async () => {
      // Client-declared type/filename are deliberately wrong: detection uses magic bytes.
      const res = await upload(alice, quiz.id, data, 'upload.bin', 'application/octet-stream');
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ mime, width, height, sizeBytes: data.length });
      expect(res.body.key).toMatch(MEDIA_KEY_RE);
      expect(res.body.key.endsWith(`.${ext}`)).toBe(true);
      expect(res.body.url).toBe(`/media/${res.body.key}`);
      const row = one<{ quiz_id: string; mime: string; width: number; height: number; size_bytes: number }>(
        srv.app.ctx.db,
        'SELECT quiz_id, mime, width, height, size_bytes FROM media WHERE key = ?',
        res.body.key,
      );
      expect(row).toEqual({ quiz_id: quiz.id, mime, width, height, size_bytes: data.length });
    });
  }

  it('rejects a text file named x.png', async () => {
    const res = await upload(alice, quiz.id, Buffer.from('just some text pretending to be an image'), 'x.png', 'image/png');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('unsupported_type');
  });

  it('rejects SVG', async () => {
    const res = await upload(alice, quiz.id, SVG, 'logo.svg', 'image/svg+xml');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('unsupported_type');
  });

  it('rejects zero and oversized dimensions and damaged headers', async () => {
    const tooWide = await upload(alice, quiz.id, png(7000, 10));
    expect(tooWide.status).toBe(400);
    expect(tooWide.body.error.code).toBe('invalid_dimensions');
    const tooTall = await upload(alice, quiz.id, gif(10, 6001));
    expect(tooTall.status).toBe(400);
    const zero = await upload(alice, quiz.id, png(0, 10));
    expect(zero.status).toBe(400);
    expect(zero.body.error.code).toBe('invalid_dimensions');
    const damaged = await upload(alice, quiz.id, PNG_1x1.subarray(0, 10));
    expect(damaged.status).toBe(400);
    expect(damaged.body.error.code).toBe('invalid_image');
    const edge = await upload(alice, quiz.id, png(6000, 6000));
    expect(edge.status).toBe(201);
  });

  it('requires a file in the `file` field', async () => {
    const none = await alice.request('POST', `/api/quizzes/${quiz.id}/media`, undefined, { form: new FormData() });
    expect(none.status).toBe(400);
    const wrongField = await upload(alice, quiz.id, PNG_1x1, 'a.png', 'image/png', 'image');
    expect(wrongField.status).toBe(400);
  });

  it('authorizes uploads: signed out 401, stranger 404, missing CSRF header 403', async () => {
    expect((await upload(new ApiClient(srv.baseUrl), quiz.id, PNG_1x1)).status).toBe(401);
    expect((await upload(bob, quiz.id, PNG_1x1)).status).toBe(404);
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(PNG_1x1)]), 'a.png');
    expect((await alice.request('POST', `/api/quizzes/${quiz.id}/media`, undefined, { form, csrf: false })).status).toBe(403);
  });
});

describe('media serving', () => {
  it('serves stored images with safe headers', async () => {
    const up = await upload(alice, quiz.id, PNG_1x1);
    const res = await fetch(`${srv.baseUrl}${up.body.url}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'");
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG_1x1)).toBe(true);

    const jpg = await upload(alice, quiz.id, jpeg(10, 10));
    const jres = await fetch(`${srv.baseUrl}${jpg.body.url}`);
    expect(jres.headers.get('content-type')).toBe('image/jpeg');
  });

  it('404s for invalid or unknown keys', async () => {
    expect((await fetch(`${srv.baseUrl}/media/not-a-key`)).status).toBe(404);
    expect((await fetch(`${srv.baseUrl}/media/AAAAAAAAAAAAAAAAAAAAAAAA.png`)).status).toBe(404);
    expect((await fetch(`${srv.baseUrl}/media/AAAAAAAAAAAAAAAAAAAAAAAA.svg`)).status).toBe(404);
    expect((await fetch(`${srv.baseUrl}/media/..%2F..%2Ftest.db`)).status).toBe(404);
  });
});

describe('media ownership in questions', () => {
  it("rejects another quiz's (or unknown) image keys with 400", async () => {
    const own = await upload(alice, quiz.id, png(50, 50));
    const foreign = await upload(alice, otherQuiz.id, png(50, 50));
    const { question } = (await alice.post(`/api/quizzes/${quiz.id}/questions`, {})).body as { question: Question };
    const url = `/api/quizzes/${quiz.id}/questions/${question.id}`;

    const bad = await alice.put(url, putBody(question, { imageKey: foreign.body.key }));
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('invalid_media');

    const badOption = await alice.put(
      url,
      putBody(question, { options: question.options.map((o, i) => (i === 2 ? { ...o, imageKey: foreign.body.key } : o)) }),
    );
    expect(badOption.status).toBe(400);

    const unknown = await alice.put(url, putBody(question, { imageKey: 'ZZZZZZZZZZZZZZZZZZZZZZZZ.png' }));
    expect(unknown.status).toBe(400);

    const ok = await alice.put(
      url,
      putBody(question, {
        imageKey: own.body.key,
        imageAlt: 'A square',
        options: question.options.map((o, i) => (i === 0 ? { ...o, imageKey: own.body.key, imageAlt: 'Same square' } : o)),
      }),
    );
    expect(ok.status).toBe(200);
    expect(ok.body.question.imageKey).toBe(own.body.key);
    expect(ok.body.question.options[0].imageKey).toBe(own.body.key);
    expect(ok.body.question.revision).toBe(2);
  });
});

describe('upload size limit', () => {
  let small: TestServer;
  beforeAll(async () => {
    small = await startTestServer({ maxUploadBytes: 1000 });
  });
  afterAll(async () => {
    await small.close();
  });

  it('returns 413 for files above maxUploadBytes', async () => {
    const api = new ApiClient(small.baseUrl);
    await api.register('size@example.test', 'password123', 'Size');
    const q = (await api.post('/api/quizzes', {})).body.quiz as QuizDraft;
    const big = Buffer.concat([png(100, 100), Buffer.alloc(4000)]);
    const res = await upload(api, q.id, big);
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('upload_invalid');
    const fits = await upload(api, q.id, png(100, 100));
    expect(fits.status).toBe(201);
  });

  it('publishes the configured limit at GET /api/config (public) so the editor can mirror it', async () => {
    const anon = await fetch(`${small.baseUrl}/api/config`);
    expect(anon.status).toBe(200);
    const body: PublicConfig = await anon.json();
    // defaultTheme: startTestServer pins it to 'auto' (ignores any DEFAULT_THEME in the shell).
    expect(body).toEqual({ maxUploadBytes: 1000, signupCodeRequired: false, defaultTheme: 'auto' });
    // Default server: 5 MB.
    expect((await new ApiClient(srv.baseUrl).get<PublicConfig>('/api/config')).body).toEqual({
      maxUploadBytes: 5 * 1024 * 1024,
      signupCodeRequired: false,
      defaultTheme: 'auto',
    });
  });
});

describe('storage quota lookup', () => {
  it("sums an account's image bytes from an index, not a scan of every upload", () => {
    const plan = all<{ detail: string }>(
      srv.app.ctx.db,
      'EXPLAIN QUERY PLAN SELECT COALESCE(SUM(size_bytes), 0) AS total FROM media WHERE uploader_id = ?',
      'someone',
    )
      .map((r) => r.detail)
      .join('\n');
    expect(plan).toMatch(/USING COVERING INDEX media_uploader \(uploader_id=\?\)/);
    expect(plan).not.toMatch(/SCAN media/);
  });
});
