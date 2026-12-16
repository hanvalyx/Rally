/**
 * The masterplan end-to-end flow, driven over real HTTP + Socket.IO against a running server:
 *
 *   owner registers → creates a draft → adds questions → creates an editor invite link →
 *   collaborator registers, previews + redeems it → collaborator uploads images and adds an
 *   image question (prompt image + an image on every option) while the owner's editor socket
 *   receives the live broadcast → owner publishes → owner launches a session → players join by
 *   PIN → every question: answers with varied timing/correctness (incl. multi-select partial
 *   credit) → reveal → leaderboard (points, ranks, movement, streaks and each phone's feedback
 *   checked against an independent computation) → final podium → results + CSV.
 *
 * Every step asserts its outcome and throws a CheckError on any mismatch. Shared by
 * `npm run demo` (5 players) and tests/flow.test.ts (3 players).
 */
import { randomUUID } from 'node:crypto';
import type { Socket } from 'socket.io-client';
import { buildLeaderboard, scoreAnswer } from '../../shared/scoring.ts';
import type {
  AnswerAck,
  AnswerOutcome,
  DisplayView,
  EditorPresence,
  GameView,
  HostView,
  ImageDisplay,
  InviteCreated,
  InvitePreview,
  JoinLookup,
  LeaderboardEntry,
  MediaUploadResult,
  PlayerFeedback,
  PlayerJoinOk,
  PlayerView,
  Question,
  QuestionType,
  QuizDraft,
  SessionCreated,
  SessionResults,
  SocketError,
} from '../../shared/types.ts';
import {
  CheckError,
  HttpClient,
  StateTracker,
  check,
  connectSocket,
  deepKeys,
  emitAck,
  expectStatus,
  sleep,
  table,
  waitForEvent,
} from './client.ts';
import { shapeCollage, shapeTile, type ShapeKind } from './quizImages.ts';

// ---------------------------------------------------------------------------
// Options / result
// ---------------------------------------------------------------------------

export interface FlowQuestion {
  type: QuestionType;
  prompt: string;
  options: { text: string; correct?: boolean }[];
  durationSec: number;
  points: number;
  explanation: string;
  /** Image framing for the image question (big screen + phones); omitted = original look. */
  imageDisplay?: ImageDisplay;
}

/**
 * What a player does on one question: answer correctly / wrongly (only wrong options), give a
 * partially correct multi-select answer, skip, or pick option #n (polls).
 */
export type Pick = 'correct' | 'wrong' | 'partial' | 'skip' | number;

export interface FlowPlayer {
  nickname: string;
  /** One entry per question (owner questions first, then the collaborator's image question). */
  plan: { pick: Pick; delayMs: number }[];
}

export interface FlowOptions {
  baseUrl: string;
  ownerQuestions: FlowQuestion[];
  /** Added by the collaborator: gets a generated prompt image and an image on EVERY option. */
  imageQuestion: FlowQuestion;
  players: FlowPlayer[];
  /** Receives one line per step (and indented detail lines). */
  log?: (line: string) => void;
  /** Require at least one rank change across the game (the plans should be designed for it). */
  expectRankMovement?: boolean;
  /** Max wait for any single expected event (default 15 s). */
  timeoutMs?: number;
}

export interface QuestionOutcome {
  index: number;
  questionId: string;
  type: QuestionType;
  prompt: string;
  answered: number;
  /** Fully correct answers. */
  correct: number;
  /** Multi-select answers that earned partial credit. */
  partial: number;
  closedBy: 'auto' | 'host';
  correctOptionIds: string[];
  /** nickname -> points awarded on this question */
  points: Record<string, number>;
  /** Nicknames whose answer was fully correct (always empty for polls). */
  correctNicknames: string[];
  /** Nicknames whose answer earned partial credit. */
  partialNicknames: string[];
  standings: LeaderboardEntry[];
}

export interface FlowResult {
  ownerEmail: string;
  quizId: string;
  sessionId: string;
  pin: string;
  snapshotVersion: number;
  imageKeys: string[];
  outcomes: QuestionOutcome[];
  podium: LeaderboardEntry[];
  finalStandings: LeaderboardEntry[];
  results: SessionResults;
  csv: string;
  rankChanges: number;
  steps: string[];
  /** Number of 'session_state' messages scanned for answer leaks. */
  scannedMessages: number;
}

/** A question as published (server-normalised), used to compute expectations. */
interface PublishedQuestion {
  index: number;
  id: string;
  type: QuestionType;
  prompt: string;
  imageKey: string | null;
  imageDisplay: ImageDisplay | null;
  points: number;
  durationSec: number;
  explanation: string;
  options: { id: string; text: string; isCorrect: boolean; imageKey: string | null }[];
  correctIds: string[];
}

interface PlayerCtx {
  spec: FlowPlayer;
  sock: Socket;
  state: StateTracker<PlayerView>;
  playerId: string;
  token: string;
}

const REVEALED_PHASES = ['REVEAL', 'LEADERBOARD', 'FINISHED'];
const OPTION_SHAPES: ShapeKind[] = ['triangle', 'square', 'pentagon', 'hexagon', 'octagon', 'star'];
const OPTION_COLOURS = ['#dc2626', '#2563eb', '#16a34a', '#d97706', '#9333ea', '#db2777'];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isError(v: unknown): v is SocketError {
  return typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false;
}

function expectOk<T>(ack: T | SocketError, what: string): T {
  if (isError(ack)) throw new CheckError(`${what}: ${ack.code} — ${ack.message}`);
  return ack;
}

const sorted = (ids: readonly string[]) => [...ids].sort();
const sameSet = (a: readonly string[], b: readonly string[]) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

/** JSON with object keys sorted, for order-independent deep comparison. */
function canonical(value: unknown): string {
  const sortKeys = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sortKeys(x)])) : v;
  return JSON.stringify(sortKeys(value));
}

function toPublished(q: Question, index: number): PublishedQuestion {
  return {
    index,
    id: q.id,
    type: q.type,
    prompt: q.prompt,
    imageKey: q.imageKey,
    imageDisplay: q.imageDisplay ?? null,
    points: q.points,
    durationSec: q.durationSec,
    explanation: q.explanation,
    options: q.options.map((o) => ({ id: o.id, text: o.text, isCorrect: o.isCorrect, imageKey: o.imageKey })),
    correctIds: q.options.filter((o) => o.isCorrect).map((o) => o.id),
  };
}

/** Option ids a player selects for a planned pick, or null for 'skip'. */
function selectionFor(q: PublishedQuestion, pick: Pick): string[] | null {
  if (pick === 'skip') return null;
  if (typeof pick === 'number') return [q.options[pick % q.options.length].id];
  if (q.type === 'poll') return [q.options[0].id]; // polls have no right/wrong
  if (pick === 'correct') return q.type === 'multi' ? [...q.correctIds] : [q.correctIds[0]];
  const incorrect = q.options.filter((o) => !o.isCorrect);
  if (pick === 'partial') {
    // Multi-select only: all correct options but one, or (one correct option) the right one plus a wrong one.
    if (q.type !== 'multi') throw new Error(`'partial' needs a multi-select question (Q${q.index + 1} is ${q.type})`);
    if (q.correctIds.length > 1) return q.correctIds.slice(0, -1);
    if (incorrect.length < 2) throw new Error(`Q${q.index + 1}: no partially correct selection exists`);
    return [q.correctIds[0], incorrect[0].id];
  }
  if (incorrect.length === 0) throw new Error(`Q${q.index + 1}: every option is correct, so no wrong answer exists`);
  return [incorrect[0].id];
}

function movement(e: LeaderboardEntry): string {
  if (e.previousRank === null) return 'new';
  const d = e.previousRank - e.rank;
  return d > 0 ? `▲${d}` : d < 0 ? `▼${-d}` : '=';
}

/** Independent streak bookkeeping (the server's rule, re-implemented here to check it). */
interface ExpectedStreak {
  streak: number;
  best: number;
  lost: number;
}

/** Next rank to chase / lead over the next rank, recomputed from the expected standings. */
function expectedStanding(standings: readonly LeaderboardEntry[], playerId: string): { nextUp: PlayerFeedback['nextUp']; leadBy: PlayerFeedback['leadBy'] } {
  const me = standings.find((e) => e.playerId === playerId)!;
  const higher = standings.filter((e) => e.score > me.score);
  if (higher.length) {
    const target = Math.min(...higher.map((e) => e.score));
    const first = standings.find((e) => e.score === target)!;
    return { nextUp: { rank: first.rank, nickname: first.nickname, pointsBehind: target - me.score }, leadBy: null };
  }
  const tied = standings.some((e) => e.playerId !== playerId && e.score === me.score);
  const lower = standings.filter((e) => e.score < me.score).map((e) => e.score);
  return { nextUp: null, leadBy: !tied && lower.length ? me.score - Math.max(...lower) : null };
}

function sameEntries(actual: readonly LeaderboardEntry[] | null | undefined, expected: readonly LeaderboardEntry[], what: string): void {
  check(actual, `${what}: missing leaderboard`);
  const pick = (e: LeaderboardEntry) => [e.playerId, e.nickname, e.score, e.rank, e.previousRank, e.lastPoints, e.streak];
  const a = JSON.stringify(actual.map(pick));
  const b = JSON.stringify(expected.map(pick));
  check(a === b, `${what}: leaderboard mismatch\n  expected ${b}\n  actual   ${a}`);
}

function parseCsv(text: string): string[][] {
  const body = text.replace(/^\uFEFF/, '').replace(/\r\n$/, '');
  // Nicknames used by the flow never contain separators or quotes, so a plain split is exact.
  return body.split('\r\n').map((line) => line.split(','));
}

// ---------------------------------------------------------------------------
// The flow
// ---------------------------------------------------------------------------

export async function runMasterplanFlow(opts: FlowOptions): Promise<FlowResult> {
  const log = opts.log ?? (() => undefined);
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const totalQuestions = opts.ownerQuestions.length + 1;
  for (const p of opts.players) {
    if (p.plan.length !== totalQuestions) throw new Error(`Player ${p.nickname} needs a plan for each of the ${totalQuestions} questions`);
  }

  const steps: string[] = [];
  const sockets: Socket[] = [];
  // Detail lines are buffered during a step and printed under its ✓ / ✗ line.
  let details: string[] = [];
  const step = async <T>(title: string, fn: () => Promise<T>): Promise<T> => {
    const t0 = Date.now();
    details = [];
    try {
      const out = await fn();
      log(`✓ ${title}  (${Date.now() - t0} ms)`);
      steps.push(title);
      return out;
    } catch (err) {
      log(`✗ ${title}: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    } finally {
      for (const line of details) log(`    ${line}`);
      details = [];
    }
  };
  const detail = (line: string) => details.push(line);
  const track = async (s: Promise<Socket>) => {
    const sock = await s;
    sockets.push(sock);
    return sock;
  };

  const runId = randomUUID().slice(0, 8);
  const owner = new HttpClient(opts.baseUrl);
  const collab = new HttpClient(opts.baseUrl);
  const ownerEmail = `owner-${runId}@rally.test`;
  const collabEmail = `collab-${runId}@rally.test`;
  const ownerName = 'Olivia Owner';
  const collabName = 'Cole Collaborator';

  try {
    // ------------------------------------------------------------- authoring
    await step('Owner registers an account', async () => {
      const res = await owner.post('/api/auth/register', { email: ownerEmail, password: 'owner-pass-123', displayName: ownerName });
      const body = expectStatus(res, 201, 'register');
      check(body.user.displayName === ownerName && owner.cookie, 'register returns the user and sets the session cookie');
      expectStatus(await owner.get('/api/auth/me'), 200, 'GET /api/auth/me');
    });

    const draft = await step('Owner creates a draft quiz', async () => {
      const res = await owner.post<{ quiz: QuizDraft }>('/api/quizzes', {
        title: 'Rally Demo — Team Kickoff',
        description: 'Built live by the demo script',
      });
      const quiz = expectStatus(res, 201, 'create quiz').quiz;
      check(quiz.status === 'draft' && quiz.questions.length === 0 && quiz.role === 'owner', 'new quiz is an empty draft owned by the caller');
      return quiz;
    });
    const quizId = draft.id;
    const published: PublishedQuestion[] = [];

    const ownerEditor = await step('Owner opens the collaborative editor (socket)', async () => {
      const sock = await track(connectSocket(opts.baseUrl, '/editor', { cookie: owner.cookie }));
      const ack = await emitAck<{ ok: true; presence: EditorPresence[] } | SocketError>(sock, 'editor:join', { quizId });
      const ok = expectOk(ack, 'editor:join');
      check(ok.presence.length === 1 && ok.presence[0].displayName === ownerName, 'presence lists only the owner');
      return sock;
    });

    let lastId: string | null = null;
    for (const [i, q] of opts.ownerQuestions.entries()) {
      await step(`Owner adds question ${i + 1} (${q.type}): "${q.prompt}"`, async () => {
        const created = expectStatus(
          await owner.post<{ question: Question; structureRevision: number }>(`/api/quizzes/${quizId}/questions`, {
            type: q.type,
            afterQuestionId: lastId,
          }),
          201,
          'add question',
        );
        const saved = expectStatus(
          await owner.put<{ question: Question }>(`/api/quizzes/${quizId}/questions/${created.question.id}`, {
            type: q.type,
            prompt: q.prompt,
            imageKey: null,
            imageAlt: '',
            durationSec: q.durationSec,
            points: q.points,
            explanation: q.explanation,
            options: q.options.map((o) => ({ id: randomUUID(), text: o.text, imageKey: null, imageAlt: '', isCorrect: o.correct === true })),
            baseRevision: created.question.revision,
          }),
          200,
          'save question',
        ).question;
        check(saved.revision === created.question.revision + 1, 'save bumps the question revision');
        check(saved.position === i, `question is at position ${i}`);
        published.push(toPublished(saved, i));
        lastId = saved.id;
      });
    }

    const invite = await step('Owner creates an editor invite link', async () => {
      const res = await owner.post<InviteCreated>(`/api/quizzes/${quizId}/invites`, {
        role: 'editor',
        label: 'Co-author',
        expiresInHours: 72,
        maxUses: 1,
      });
      const body = expectStatus(res, 201, 'create invite');
      check(body.invite.role === 'editor' && body.invite.active && body.url.endsWith(`/invite/${body.token}`), 'invite is active and its URL carries the token');
      const listed = await owner.get(`/api/quizzes/${quizId}/invites`);
      expectStatus(listed, 200, 'list invites');
      check(!listed.text.includes(body.token), 'the invite list never repeats the token');
      detail(`invite URL: ${body.url.replace(body.token, `${body.token.slice(0, 6)}…`)}`);
      return body;
    });

    await step('Collaborator registers an account', async () => {
      const res = await collab.post('/api/auth/register', { email: collabEmail, password: 'collab-pass-123', displayName: collabName });
      expectStatus(res, 201, 'register collaborator');
    });

    await step('Collaborator previews the invite', async () => {
      const preview = expectStatus(await collab.get<InvitePreview>(`/api/invites/${invite.token}`), 200, 'preview invite');
      check(preview.valid && preview.role === 'editor' && preview.quizId === quizId && preview.alreadyMember === false, 'preview shows a valid editor invite for this quiz');
      check(preview.invitedBy === ownerName && preview.quizTitle === draft.title, 'preview names the inviter and quiz');
    });

    await step('Collaborator redeems the invite and becomes an editor', async () => {
      const redeemed = expectStatus(await collab.post<{ quizId: string; role: string }>(`/api/invites/${invite.token}/redeem`), 200, 'redeem');
      check(redeemed.quizId === quizId && redeemed.role === 'editor', 'redeem grants the editor role');
      const quiz = expectStatus(await collab.get<{ quiz: QuizDraft }>(`/api/quizzes/${quizId}`), 200, 'collaborator opens quiz').quiz;
      check(quiz.role === 'editor' && quiz.questions.length === opts.ownerQuestions.length, 'collaborator sees the draft as an editor');
      const anonymous = await new HttpClient(opts.baseUrl).get(`/api/invites/${invite.token}`);
      check(anonymous.status === 401, 'invite preview requires sign-in');
    });

    const collabEditor = await step("Collaborator joins the editor; owner sees their presence", async () => {
      const presence = waitForEvent<EditorPresence[]>(ownerEditor, 'editor:presence', (list) => list.length === 2, timeoutMs);
      const sock = await track(connectSocket(opts.baseUrl, '/editor', { cookie: collab.cookie }));
      expectOk(await emitAck(sock, 'editor:join', { quizId }), 'collaborator editor:join');
      const list = await presence;
      check(list.map((p) => p.displayName).join() === `${ownerName},${collabName}`, 'presence lists owner then collaborator');
      return sock;
    });

    const imageKeys: string[] = [];
    const imageQ = opts.imageQuestion;
    const uploads = await step(`Collaborator uploads ${imageQ.options.length + 1} generated images`, async () => {
      const prompt = shapeCollage('A collage of colourful geometric shapes on a dark background.');
      const optionImages = imageQ.options.map((o, i) =>
        shapeTile(OPTION_SHAPES[i % OPTION_SHAPES.length], OPTION_COLOURS[i % OPTION_COLOURS.length], '#f8fafc', `A ${OPTION_SHAPES[i % OPTION_SHAPES.length]} labelled ${o.text}.`),
      );
      const results: MediaUploadResult[] = [];
      for (const [i, img] of [prompt, ...optionImages].entries()) {
        const res = await collab.upload<MediaUploadResult>(quizId, img.png, `image-${i}.png`);
        const body = expectStatus(res, 201, `upload image ${i}`);
        check(body.mime === 'image/png' && body.width === img.width && body.height === img.height, 'upload reports the sniffed type and dimensions');
        const served = await fetch(opts.baseUrl + body.url);
        check(served.status === 200 && served.headers.get('content-type') === 'image/png', 'uploaded image is served back');
        check(served.headers.get('x-content-type-options') === 'nosniff', 'media is served with nosniff');
        results.push(body);
        imageKeys.push(body.key);
      }
      return { prompt: { ...results[0], alt: prompt.alt }, options: results.slice(1).map((r, i) => ({ ...r, alt: optionImages[i].alt })) };
    });

    await step("Collaborator adds an image question; owner's editor receives it live", async () => {
      const created = expectStatus(
        await collab.post<{ question: Question; structureRevision: number }>(`/api/quizzes/${quizId}/questions`, { type: imageQ.type }),
        201,
        'collaborator adds question',
      );
      const qid = created.question.id;
      const focused = waitForEvent<EditorPresence[]>(ownerEditor, 'editor:presence', (list) => list.some((p) => p.displayName === collabName && p.questionId === qid), timeoutMs);
      expectOk(await emitAck(collabEditor, 'editor:focus', { quizId, questionId: qid }), 'editor:focus');
      await focused;

      const live = waitForEvent<{ question: Question }>(ownerEditor, 'quiz:question_upserted', (p) => p.question.id === qid && p.question.imageKey !== null, timeoutMs);
      const saved = expectStatus(
        await collab.put<{ question: Question }>(`/api/quizzes/${quizId}/questions/${qid}`, {
          type: imageQ.type,
          prompt: imageQ.prompt,
          imageKey: uploads.prompt.key,
          imageAlt: uploads.prompt.alt,
          durationSec: imageQ.durationSec,
          points: imageQ.points,
          explanation: imageQ.explanation,
          options: imageQ.options.map((o, i) => ({
            id: randomUUID(),
            text: o.text,
            imageKey: uploads.options[i].key,
            imageAlt: uploads.options[i].alt,
            isCorrect: o.correct === true,
          })),
          ...(imageQ.imageDisplay ? { imageDisplay: imageQ.imageDisplay } : {}),
          baseRevision: created.question.revision,
        }),
        200,
        'save image question',
      ).question;
      if (imageQ.imageDisplay) check(canonical(saved.imageDisplay) === canonical(imageQ.imageDisplay), 'the image framing (big screen + phones) is saved with the question');
      const broadcast = (await live).question;
      check(broadcast.revision === saved.revision, 'broadcast carries the saved revision');
      check(broadcast.imageKey === uploads.prompt.key, 'broadcast carries the prompt image');
      check(
        broadcast.options.length === imageQ.options.length && broadcast.options.every((o, i) => o.imageKey === uploads.options[i].key && o.imageAlt.length > 0),
        'broadcast carries an image (with alt text) on every option',
      );
      check(broadcast.updatedBy?.displayName === collabName, 'broadcast names the collaborator as the author');
      published.push(toPublished(saved, published.length));
      detail(`owner received quiz:question_upserted for "${broadcast.prompt}" (rev ${broadcast.revision}, ${broadcast.options.length} option images)`);
    });

    await step('Editor role cannot publish, launch or manage invites (403)', async () => {
      expectStatus(await collab.post(`/api/quizzes/${quizId}/publish`), 403, 'editor publish');
      expectStatus(await collab.post(`/api/quizzes/${quizId}/sessions`, {}), 403, 'editor launch');
      expectStatus(await collab.post(`/api/quizzes/${quizId}/invites`, { role: 'editor' }), 403, 'editor create invite');
    });

    const snapshotVersion = await step('Owner validates and publishes the quiz', async () => {
      const issues = expectStatus(await owner.get<{ issues: unknown[] }>(`/api/quizzes/${quizId}/validate`), 200, 'validate').issues;
      check(issues.length === 0, `draft has no publish issues (got ${JSON.stringify(issues)})`);
      const announced = waitForEvent<{ version: number }>(collabEditor, 'quiz:published', () => true, timeoutMs);
      const res = expectStatus(await owner.post<{ version: number; publishedAt: number }>(`/api/quizzes/${quizId}/publish`), 200, 'publish');
      check(res.version === 1, 'first publish creates snapshot v1');
      check((await announced).version === 1, 'collaborators are told about the publish');
      const quiz = expectStatus(await owner.get<{ quiz: QuizDraft }>(`/api/quizzes/${quizId}`), 200, 'reload quiz').quiz;
      check(quiz.status === 'published' && !quiz.hasUnpublishedChanges && quiz.questions.length === totalQuestions, 'quiz is published with no pending changes');
      return res.version;
    });

    for (const s of [ownerEditor, collabEditor]) s.close();

    // ------------------------------------------------------------- live game
    const session = await step('Owner launches a live session', async () => {
      const body = expectStatus(await owner.post<SessionCreated>(`/api/quizzes/${quizId}/sessions`, {}), 201, 'launch');
      check(/^\d{6}$/.test(body.pin), 'session has a 6-digit PIN');
      check(body.joinUrl.endsWith(`/join/${body.pin}`) && body.displayUrl.endsWith(`/display/${body.sessionId}`), 'join and display URLs are distinct');
      detail(`PIN ${body.pin} · join ${body.joinUrl}`);
      return body;
    });
    const { sessionId, pin } = session;

    const { hostSock, host, display } = await step('Host console and projector display attach', async () => {
      const hostSock = await track(connectSocket(opts.baseUrl, '/game', { cookie: owner.cookie }));
      const host = new StateTracker<HostView>(hostSock, 'host');
      expectOk(await emitAck(hostSock, 'host:attach', { sessionId }), 'host:attach');
      const lobby = await host.wait((v) => v.phase === 'LOBBY', { timeoutMs, what: 'LOBBY' });
      check(lobby.pin === pin && lobby.totalQuestions === totalQuestions, 'host sees the lobby with the PIN');
      const displaySock = await track(connectSocket(opts.baseUrl, '/game'));
      const display = new StateTracker<DisplayView>(displaySock, 'display');
      expectOk(await emitAck(displaySock, 'display:attach', { sessionId }), 'display:attach');
      await display.wait((v) => v.phase === 'LOBBY', { timeoutMs, what: 'display LOBBY' });
      return { hostSock, host, display };
    });

    const action = async (a: string) => expectOk(await emitAck(hostSock, 'host:action', { sessionId, action: a }), `host:action ${a}`);

    const players = await step(`${opts.players.length} players join by PIN`, async () => {
      const out: PlayerCtx[] = [];
      for (const spec of opts.players) {
        const lookup = expectStatus(await new HttpClient(opts.baseUrl).get<JoinLookup>(`/api/join/${pin}`), 200, 'PIN lookup');
        check(lookup.sessionId === sessionId && lookup.joinable, 'PIN resolves to a joinable session');
        const sock = await track(connectSocket(opts.baseUrl, '/game'));
        const state = new StateTracker<PlayerView>(sock, spec.nickname);
        const ack = expectOk(await emitAck<PlayerJoinOk | SocketError>(sock, 'player:join', { pin, nickname: spec.nickname }), `join ${spec.nickname}`);
        await state.wait((v) => v.me.playerId === ack.playerId, { timeoutMs, what: 'own view' });
        out.push({ spec, sock, state, playerId: ack.playerId, token: ack.reconnectToken });
      }
      const lobby = await host.wait((v) => v.roster.length === out.length && v.roster.every((r) => r.connected), { timeoutMs, what: 'full roster' });
      check(lobby.roster.map((r) => r.nickname).join() === opts.players.map((p) => p.nickname).join(), 'host roster lists every player');
      detail(`roster: ${lobby.roster.map((r) => r.nickname).join(', ')}`);
      return out;
    });

    // Independent expectations, recomputed from answer acks.
    const totals = new Map(players.map((p) => [p.playerId, 0]));
    const streaks = new Map<string, ExpectedStreak>(players.map((p) => [p.playerId, { streak: 0, best: 0, lost: 0 }]));
    let prevRanks = new Map<string, number>();
    const outcomes: QuestionOutcome[] = [];
    let rankChanges = 0;

    for (const q of published) {
      const i = q.index;
      const title = `Q${i + 1}/${totalQuestions} ${q.type}${q.options.some((o) => o.imageKey) ? ' (image options)' : ''}: "${q.prompt}"`;
      await step(title, async () => {
        const playerMarks = players.map((p) => p.state.mark());
        const hostMark = host.mark();
        const displayMark = display.mark();

        await action(i === 0 ? 'start' : 'next');
        const countdown = await display.wait((v) => v.phase === 'COUNTDOWN' && v.questionIndex === i, { from: displayMark, timeoutMs, what: 'COUNTDOWN' });
        check(countdown.question?.id === q.id && countdown.question.options.length === 0, 'countdown shows the prompt (and image) but no options');
        check(
          countdown.question.imageUrl === (q.imageKey ? `/media/${q.imageKey}` : null) && canonical(countdown.question.imageDisplay) === canonical(q.imageDisplay),
          'countdown carries the question image and its framing',
        );

        const opened = await Promise.all(
          players.map((p, k) => p.state.wait((v) => v.phase === 'QUESTION_OPEN' && v.questionIndex === i, { from: playerMarks[k], timeoutMs, what: `Q${i + 1} open` })),
        );
        for (const v of opened) {
          check(v.question?.id === q.id, 'players get the right question');
          check(JSON.stringify(v.question.options.map((o) => o.id)) === JSON.stringify(q.options.map((o) => o.id)), 'players get every option in order');
          check(canonical(v.question.imageDisplay) === canonical(q.imageDisplay), 'players get the image framing');
        }

        // Answers, each after the player's planned delay.
        const answers = await Promise.all(
          players.map(async (p) => {
            const plan = p.spec.plan[i];
            const sel = selectionFor(q, plan.pick);
            if (!sel) return { p, sel: null, ack: null, submissionId: '' };
            await sleep(plan.delayMs);
            const submissionId = randomUUID();
            const ack = expectOk(
              await emitAck<AnswerAck | SocketError>(p.sock, 'player:answer', { sessionId, questionIndex: i, optionIds: sel, submissionId }),
              `${p.spec.nickname} answers Q${i + 1}`,
            );
            check(ack.questionIndex === i && !ack.duplicate && sameSet(ack.optionIds, sel), 'answer ack echoes the accepted answer');
            check(Object.keys(ack).sort().join() === 'duplicate,ok,optionIds,questionIndex,responseMs', 'answer ack carries no correctness');
            return { p, sel, ack, submissionId };
          }),
        );
        const answered = answers.filter((a) => a.ack !== null);

        let closedBy: 'auto' | 'host' = 'auto';
        if (answered.length < players.length) {
          await host.wait((v) => v.phase === 'QUESTION_OPEN' && v.answeredCount === answered.length, { from: hostMark, timeoutMs, what: 'answer count' });
          await action('close');
          closedBy = 'host';
        }

        const revealed = await host.wait((v) => v.phase === 'REVEAL' && v.questionIndex === i, { from: hostMark, timeoutMs, what: 'REVEAL' });
        await display.wait((v) => v.phase === 'REVEAL' && v.questionIndex === i, { from: displayMark, timeoutMs, what: 'display REVEAL' });
        const playerReveals = await Promise.all(
          players.map((p, k) => p.state.wait((v) => v.phase === 'REVEAL' && v.questionIndex === i, { from: playerMarks[k], timeoutMs, what: 'REVEAL' })),
        );

        // Idempotent retry: the first answer re-sent with the same submissionId is acknowledged as a duplicate.
        if (answered[0]) {
          const first = answered[0];
          const retry = expectOk(
            await emitAck<AnswerAck | SocketError>(first.p.sock, 'player:answer', { sessionId, questionIndex: i, optionIds: first.sel, submissionId: first.submissionId }),
            'duplicate retry',
          );
          check(retry.duplicate && retry.responseMs === first.ack!.responseMs, 'a retried submission is idempotent (duplicate: true)');
        }

        // Reveal content matches the authored answer key.
        const reveal = revealed.reveal;
        check(reveal, 'host view has reveal info');
        check(sameSet(reveal.correctOptionIds, q.correctIds), 'reveal shows the authored correct options');
        check(reveal.explanation === q.explanation, 'reveal shows the explanation');
        // Judge + score every answer independently (multi-select earns partial credit).
        const outcome = new Map<string, AnswerOutcome>();
        const accuracy = new Map<string, number>();
        const points = new Map<string, number>();
        for (const a of answers) {
          if (!a.ack || !a.sel) {
            outcome.set(a.p.playerId, 'no_answer');
            accuracy.set(a.p.playerId, 0);
            points.set(a.p.playerId, 0);
            continue;
          }
          const s = scoreAnswer({
            type: q.type,
            selectedIds: a.sel,
            correctIds: q.correctIds,
            optionCount: q.options.length,
            basePoints: q.points,
            durationMs: q.durationSec * 1000,
            responseMs: a.ack.responseMs,
          });
          outcome.set(a.p.playerId, s.outcome);
          accuracy.set(a.p.playerId, s.accuracy);
          points.set(a.p.playerId, s.points);
        }
        const correctCount = [...outcome.values()].filter((o) => o === 'correct').length;
        const partialCount = [...outcome.values()].filter((o) => o === 'partial').length;
        check(
          reveal.answeredCount === answered.length && reveal.correctCount === correctCount && reveal.partialCount === partialCount,
          `reveal counts match the answers sent (answered ${answered.length}, correct ${correctCount}, partial ${partialCount})`,
        );
        for (const o of q.options) {
          const expected = answered.filter((a) => a.sel!.includes(o.id)).length;
          check(reveal.counts[o.id] === expected, `reveal count for option "${o.text || o.id}"`);
        }

        // Each phone shows its own result, with points equal to the scoring formula.
        players.forEach((p, k) => {
          const result = playerReveals[k].result;
          check(result, `${p.spec.nickname} gets a result`);
          const exp = points.get(p.playerId)!;
          check(result.answered === (answers[k].ack !== null), `${p.spec.nickname} answered flag`);
          check(result.correct === (q.type === 'poll' ? null : outcome.get(p.playerId) === 'correct'), `${p.spec.nickname} correctness`);
          check(result.outcome === outcome.get(p.playerId), `${p.spec.nickname} outcome: expected ${outcome.get(p.playerId)}, got ${result.outcome}`);
          check(result.accuracy === accuracy.get(p.playerId), `${p.spec.nickname} accuracy: expected ${accuracy.get(p.playerId)}, got ${result.accuracy}`);
          check(result.pointsAwarded === exp, `${p.spec.nickname} points: expected ${exp}, got ${result.pointsAwarded}`);
          totals.set(p.playerId, totals.get(p.playerId)! + exp);
        });

        // Streaks: fully correct extends, partial / wrong / no answer ends (reported when >= 2), polls skipped.
        for (const p of players) {
          const s = streaks.get(p.playerId)!;
          if (q.type === 'poll') s.lost = 0;
          else if (outcome.get(p.playerId) === 'correct') {
            s.streak += 1;
            s.best = Math.max(s.best, s.streak);
            s.lost = 0;
          } else {
            s.lost = s.streak >= 2 ? s.streak : 0;
            s.streak = 0;
          }
        }

        // Leaderboard after EVERY question, with rank movement.
        const boardMark = host.mark();
        const displayBoardMark = display.mark();
        const playerBoardMarks = players.map((p) => p.state.mark());
        await action('show_leaderboard');
        const board = await host.wait((v) => v.phase === 'LEADERBOARD' && v.questionIndex === i, { from: boardMark, timeoutMs, what: 'LEADERBOARD' });
        const expected = buildLeaderboard(
          players.map((p) => ({ playerId: p.playerId, nickname: p.spec.nickname, score: totals.get(p.playerId)! })),
          prevRanks,
          points,
          new Map(players.map((p) => [p.playerId, streaks.get(p.playerId)!.streak])),
        );
        sameEntries(board.standings, expected, 'host standings');
        sameEntries(board.leaderboard, expected.slice(0, 10), 'host stage leaderboard');
        const stage = await display.wait((v) => v.phase === 'LEADERBOARD' && v.questionIndex === i, { from: displayBoardMark, timeoutMs, what: 'display LEADERBOARD' });
        sameEntries(stage.leaderboard, expected.slice(0, 10), 'projector leaderboard');
        await Promise.all(
          players.map(async (p, k) => {
            const v = await p.state.wait((pv) => pv.phase === 'LEADERBOARD' && pv.questionIndex === i, { from: playerBoardMarks[k], timeoutMs, what: 'LEADERBOARD' });
            const mine = expected.find((e) => e.playerId === p.playerId)!;
            const nick = p.spec.nickname;
            sameEntries(v.leaderboardTop, expected.slice(0, 5), `${nick} phone top 5`);
            check(v.me.rank === mine.rank && v.me.score === mine.score && v.me.previousRank === mine.previousRank, `${nick} sees own rank ${mine.rank}`);
            // Personal feedback: the same on the reveal and the leaderboard, derived from the shared standings.
            const fb = v.feedback;
            check(fb, `${nick} gets feedback on the leaderboard`);
            check(JSON.stringify(playerReveals[k].feedback) === JSON.stringify(fb), `${nick} feedback is the same on the reveal and the leaderboard`);
            const s = streaks.get(p.playerId)!;
            check(
              fb.streak === s.streak && fb.bestStreak === s.best && fb.streakLost === s.lost,
              `${nick} streak: expected ${JSON.stringify(s)}, got ${JSON.stringify([fb.streak, fb.bestStreak, fb.streakLost])}`,
            );
            const delta = mine.previousRank === null ? null : mine.previousRank - mine.rank;
            check(fb.rank === mine.rank && fb.previousRank === mine.previousRank && fb.rankDelta === delta, `${nick} feedback rank movement`);
            const exp = expectedStanding(expected, p.playerId);
            check(
              JSON.stringify(fb.nextUp) === JSON.stringify(exp.nextUp) && fb.leadBy === exp.leadBy,
              `${nick} next rank / lead: expected ${JSON.stringify(exp)}, got ${JSON.stringify({ nextUp: fb.nextUp, leadBy: fb.leadBy })}`,
            );
            check(fb.playerCount === players.length && fb.questionsLeft === totalQuestions - i - 1, `${nick} feedback player count / questions left`);
          }),
        );
        rankChanges += expected.filter((e) => e.previousRank !== null && e.previousRank !== e.rank).length;
        prevRanks = new Map(expected.map((e) => [e.playerId, e.rank]));

        const judged = q.type === 'poll' ? 'poll (unscored)' : `${correctCount} correct${q.type === 'multi' ? `, ${partialCount} partial credit` : ''}`;
        detail(`${answered.length}/${players.length} answered · ${judged} · ${closedBy === 'host' ? 'host closed the question' : 'auto-locked when everyone answered'}`);
        for (const line of table(
          ['#', 'move', 'player', 'answer', 'points', 'total', 'streak'],
          expected.map((e) => [e.rank, movement(e), e.nickname, outcome.get(e.playerId)!, `+${e.lastPoints}`, e.score, e.streak]),
          ['r', 'l', 'l', 'l', 'r', 'r', 'r'],
        ).split('\n')) {
          detail(line);
        }

        outcomes.push({
          index: i,
          questionId: q.id,
          type: q.type,
          prompt: q.prompt,
          answered: answered.length,
          correct: correctCount,
          partial: partialCount,
          closedBy,
          correctOptionIds: [...reveal.correctOptionIds],
          points: Object.fromEntries(players.map((p) => [p.spec.nickname, points.get(p.playerId)!])),
          correctNicknames: players.filter((p) => outcome.get(p.playerId) === 'correct').map((p) => p.spec.nickname),
          partialNicknames: players.filter((p) => outcome.get(p.playerId) === 'partial').map((p) => p.spec.nickname),
          standings: expected,
        });
      });
    }

    if (opts.expectRankMovement) {
      await step('Rank movement happened during the game', async () => {
        check(rankChanges > 0, 'at least one player changed rank between questions');
        detail(`${rankChanges} rank change(s) across ${totalQuestions} leaderboards`);
      });
    }

    const { podium, finalStandings } = await step('Host ends the game: final podium', async () => {
      const hostMark = host.mark();
      const displayMark = display.mark();
      const marks = players.map((p) => p.state.mark());
      await action('finish');
      const fin = await host.wait((v) => v.phase === 'FINISHED', { from: hostMark, timeoutMs, what: 'FINISHED' });
      const expected = outcomes.at(-1)!.standings;
      sameEntries(fin.standings, expected, 'final standings');
      // Contract: the podium holds ranks 1-3 among players who scored (> 0 points).
      const podium = expected.filter((e) => e.rank <= 3 && e.score > 0);
      sameEntries(fin.podium, podium, 'host podium');
      const stage = await display.wait((v) => v.phase === 'FINISHED', { from: displayMark, timeoutMs, what: 'display FINISHED' });
      sameEntries(stage.podium, podium, 'projector podium');
      await Promise.all(
        players.map(async (p, k) => {
          const v = await p.state.wait((pv) => pv.phase === 'FINISHED', { from: marks[k], timeoutMs, what: 'FINISHED' });
          const mine = expected.find((e) => e.playerId === p.playerId)!;
          check(v.me.rank === mine.rank, `${p.spec.nickname} sees final rank`);
          check(v.feedback?.rank === mine.rank && v.feedback.streak === mine.streak && v.feedback.questionsLeft === 0, `${p.spec.nickname} final feedback`);
        }),
      );
      detail(`podium: ${podium.map((e) => `${e.rank}. ${e.nickname} (${e.score})`).join(' · ')}`);
      return { podium, finalStandings: expected };
    });

    const { results, csv } = await step('Results and CSV export fetched', async () => {
      const results = expectStatus(await owner.get<SessionResults>(`/api/sessions/${sessionId}/results`), 200, 'results');
      check(results.status === 'finished' && results.phase === 'FINISHED' && results.playerCount === players.length, 'results describe a finished game');
      check(
        JSON.stringify(results.standings.map((e) => [e.playerId, e.score, e.rank])) === JSON.stringify(finalStandings.map((e) => [e.playerId, e.score, e.rank])),
        'results standings match the final leaderboard',
      );
      results.questions.forEach((qs, i) => {
        check(
          qs.questionId === published[i].id && qs.answeredCount === outcomes[i].answered && qs.correctCount === outcomes[i].correct && qs.partialCount === outcomes[i].partial,
          `results stats for Q${i + 1}`,
        );
      });

      const res = await owner.get(`/api/sessions/${sessionId}/results.csv`);
      expectStatus(res, 200, 'results.csv');
      check((res.headers.get('content-type') ?? '').startsWith('text/csv'), 'CSV content type');
      const rows = parseCsv(res.text);
      // Pre-partial-credit layout kept (Rank, Nickname, Score, Correct, Q1…Qn); `Partial` is appended last.
      check(rows[0].join() === ['Rank', 'Nickname', 'Score', 'Correct', ...published.map((_, i) => `Q${i + 1}`), 'Partial'].join(), 'CSV header');
      check(rows.length === players.length + 1, 'one CSV row per player');
      finalStandings.forEach((e, r) => {
        const row = rows[r + 1];
        const perQuestion = row.slice(4, 4 + published.length).map(Number);
        const correct = outcomes.filter((o) => o.correctNicknames.includes(e.nickname)).length;
        const partial = outcomes.filter((o) => o.partialNicknames.includes(e.nickname)).length;
        check(row.length === 5 + published.length, `CSV row width for ${e.nickname}`);
        check(Number(row[0]) === e.rank && row[1] === e.nickname && Number(row[2]) === e.score, `CSV row for ${e.nickname}`);
        check(Number(row[3]) === correct, `CSV correct count for ${e.nickname}`);
        check(Number(row[4 + published.length]) === partial, `CSV partial count for ${e.nickname}`);
        check(perQuestion.reduce((s, n) => s + n, 0) === e.score, `CSV per-question points add up for ${e.nickname}`);
      });
      detail(`results: ${results.questions.length} questions, ${results.standings.length} players · CSV ${rows.length - 1} rows`);
      return { results, csv: res.text };
    });

    const scannedMessages = await step('No correct answers, options (in the countdown), feedback or tokens reached the projector/phones too early', async () => {
      const explanations = published.map((q) => q.explanation).filter(Boolean);
      const tokens = players.map((p) => p.token);
      let scanned = 0;
      const scan = (label: string, msgs: { msg: { view: GameView } }[]) => {
        for (const { msg } of msgs) {
          scanned++;
          const json = JSON.stringify(msg);
          check(!tokens.some((t) => json.includes(t)), `${label}: reconnect token leaked`);
          const keys = deepKeys(msg.view);
          check(!keys.has('isCorrect'), `${label}: isCorrect leaked (${msg.view.phase})`);
          if (REVEALED_PHASES.includes(msg.view.phase)) continue;
          check(!keys.has('correctOptionIds'), `${label}: correctOptionIds before reveal (${msg.view.phase})`);
          check(!explanations.some((e) => json.includes(e)), `${label}: explanation before reveal (${msg.view.phase})`);
          check(!('feedback' in msg.view) || msg.view.feedback === null, `${label}: feedback before reveal (${msg.view.phase})`);
          const counting = msg.view.phase === 'COUNTDOWN' || (msg.view.phase === 'PAUSED' && msg.view.pausedFrom === 'COUNTDOWN');
          if (counting) {
            const q = published[msg.view.questionIndex];
            check(!q.options.some((o) => json.includes(o.id)), `${label}: options sent during the countdown (Q${q.index + 1})`);
          }
        }
      };
      scan('display', display.messages);
      scan('host', host.messages);
      for (const p of players) scan(p.spec.nickname, p.state.messages);
      detail(`${scanned} session_state messages scanned`);
      return scanned;
    });

    return {
      ownerEmail,
      quizId,
      sessionId,
      pin,
      snapshotVersion,
      imageKeys,
      outcomes,
      podium,
      finalStandings,
      results,
      csv,
      rankChanges,
      steps,
      scannedMessages,
    };
  } finally {
    for (const s of sockets) s.close();
  }
}
