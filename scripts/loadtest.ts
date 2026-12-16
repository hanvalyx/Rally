/**
 * npm run loadtest -- [--players 50] [options]
 *
 * Default: boots an in-process Rally server on a temp database, seeds the demo quiz
 * ("Team Kickoff Trivia", 10 questions), launches a session as the demo host, joins N bot
 * players over Socket.IO, and lets the host auto-advance through every question while bots
 * answer with random delays/choices. Then it verifies:
 *   - every player received every phase of every question (and the final podium)
 *   - every answer was accepted exactly once (retries are acknowledged as duplicates)
 *   - server points + outcome == recomputed independently from the formula (multi-select partial
 *     credit included) and the answer acks
 *   - every phone's answer streak == recomputed from its revealed outcomes; final feedback agrees
 *     with the host's standings
 *   - DB: one answer row per (player, question); sum(players.total_score) == sum(answers.awarded_points)
 *     == sum(score_events.delta)
 * and reports join / answer-ack / broadcast latency (p50 / p95 / max).
 *
 * External server:  --url http://host:3000 --pin 123456 [--host-email E --host-password P]
 *   Bots join an existing session. With host credentials the script also attaches as the
 *   session host and auto-advances; otherwise drive the game from the host screen.
 *   The server should run with DISABLE_RATE_LIMIT=1 (all bots share one IP; joins are
 *   limited to 10/min per IP). DB checks are only available in-process.
 *
 * Other options: --countdown-ms 1000 --min-delay 200 --max-delay 2000 --retry-rate 0.1
 *                --reveal-ms 300 --board-ms 300 --seed <n> --timeout-min 15
 */
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import type { Socket } from 'socket.io-client';
import { LIMITS } from '../shared/constants.ts';
import { scoreAnswer } from '../shared/scoring.ts';
import type {
  AnswerAck,
  GameEventName,
  GamePhase,
  HostView,
  JoinLookup,
  PlayerFeedback,
  PlayerJoinOk,
  PlayerResult,
  PlayerView,
  PublicQuestion,
  QuizSummary,
  SessionCreated,
  SessionStateMessage,
  SocketError,
} from '../shared/types.ts';
import { DEMO_HOST, DEMO_PASSWORD, DEMO_QUIZ_TITLE, seedDemoData } from '../server/db/seed.ts';
import { HttpClient, StateTracker, connectSocket, emitAck, expectStatus, percentile, sleep, table } from './lib/client.ts';
import { startLocalServer, type LocalServer } from './lib/server.ts';

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

interface Options {
  players: number;
  url?: string;
  pin?: string;
  hostEmail?: string;
  hostPassword?: string;
  countdownMs: number;
  minDelay: number;
  maxDelay: number;
  retryRate: number;
  revealMs: number;
  boardMs: number;
  seed: number;
  timeoutMin: number;
}

const USAGE = `Usage: npm run loadtest -- [--players 50] [--url http://host:3000 --pin 123456 [--host-email E --host-password P]]
  [--countdown-ms 1000] [--min-delay 200] [--max-delay 2000] [--retry-rate 0.1] [--reveal-ms 300] [--board-ms 300]
  [--seed N] [--timeout-min 15]`;

function parseOptions(): Options {
  const { values } = parseArgs({
    options: {
      players: { type: 'string', short: 'n' },
      url: { type: 'string' },
      pin: { type: 'string' },
      'host-email': { type: 'string' },
      'host-password': { type: 'string' },
      'countdown-ms': { type: 'string' },
      'min-delay': { type: 'string' },
      'max-delay': { type: 'string' },
      'retry-rate': { type: 'string' },
      'reveal-ms': { type: 'string' },
      'board-ms': { type: 'string' },
      seed: { type: 'string' },
      'timeout-min': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    strict: true,
  });
  if (values.help) {
    console.log(USAGE);
    process.exit(0);
  }
  const num = (name: string, raw: string | undefined, fallback: number, min: number, max: number) => {
    if (raw === undefined) return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < min || n > max) throw new Error(`--${name} must be a number between ${min} and ${max}`);
    return n;
  };
  const opts: Options = {
    players: Math.round(num('players', values.players, 50, 1, LIMITS.maxPlayersPerSession)),
    url: values.url?.replace(/\/+$/, ''),
    pin: values.pin,
    hostEmail: values['host-email'],
    hostPassword: values['host-password'],
    countdownMs: num('countdown-ms', values['countdown-ms'], 1000, 0, 60_000),
    minDelay: num('min-delay', values['min-delay'], 200, 0, 60_000),
    maxDelay: num('max-delay', values['max-delay'], 2000, 0, 60_000),
    retryRate: num('retry-rate', values['retry-rate'], 0.1, 0, 1),
    revealMs: num('reveal-ms', values['reveal-ms'], 300, 0, 60_000),
    boardMs: num('board-ms', values['board-ms'], 300, 0, 60_000),
    seed: Math.round(num('seed', values.seed, Math.floor(Math.random() * 2 ** 31), 0, 2 ** 31)),
    timeoutMin: num('timeout-min', values['timeout-min'], 15, 1, 240),
  };
  if (opts.maxDelay < opts.minDelay) throw new Error('--max-delay must be >= --min-delay');
  if (opts.url && !opts.pin) throw new Error('--pin is required with --url');
  if (!opts.url && opts.pin) throw new Error('--pin only applies with --url');
  if (opts.pin && !/^\d{6}$/.test(opts.pin)) throw new Error('--pin must be 6 digits');
  if (!!opts.hostEmail !== !!opts.hostPassword) throw new Error('--host-email and --host-password go together');
  return opts;
}

/** Small deterministic PRNG (mulberry32) so a run can be reproduced with --seed. */
function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Bot player
// ---------------------------------------------------------------------------

const PHASE_EVENTS: readonly GameEventName[] = ['countdown_started', 'question_opened', 'question_closed', 'answer_revealed', 'leaderboard_updated', 'game_finished'];
const REQUIRED_PHASES: readonly GamePhase[] = ['COUNTDOWN', 'QUESTION_OPEN', 'ANSWER_LOCKED', 'REVEAL', 'LEADERBOARD'];

interface BotAnswer {
  optionIds: string[];
  submissionId: string;
  ack: AnswerAck;
  ackMs: number;
  retry?: AnswerAck | SocketError;
}

interface Delivery {
  key: string;
  event: GameEventName;
  serverNow: number;
  receivedAt: number;
}

class Bot {
  readonly nickname: string;
  readonly sock: Socket;
  readonly sessionId: string;
  playerId = '';
  readonly phases = new Map<number, Set<GamePhase>>();
  readonly answers = new Map<number, BotAnswer>();
  readonly results = new Map<number, { result: PlayerResult; question: PublicQuestion; feedback: PlayerFeedback | null }>();
  readonly deliveries: Delivery[] = [];
  readonly errors: string[] = [];
  finished = false;
  ended = false;
  finalScore: number | null = null;
  finalRank: number | null = null;
  finalFeedback: PlayerFeedback | null = null;
  messageCount = 0;
  private readonly scheduled = new Set<number>();
  private readonly rng: () => number;
  private readonly opts: Options;

  constructor(nickname: string, sock: Socket, sessionId: string, rng: () => number, opts: Options) {
    this.nickname = nickname;
    this.sock = sock;
    this.sessionId = sessionId;
    this.rng = rng;
    this.opts = opts;
    sock.on('session_state', (msg: SessionStateMessage<PlayerView>) => this.onState(msg));
    sock.on('disconnect', (reason) => {
      if (!this.ended) this.errors.push(`disconnected: ${reason}`);
    });
    sock.on('kicked', () => this.errors.push('kicked by host'));
  }

  private onState(msg: SessionStateMessage<PlayerView>): void {
    const receivedAt = Date.now();
    const v = msg.view;
    this.messageCount++;
    if (PHASE_EVENTS.includes(msg.event)) {
      this.deliveries.push({ key: `${msg.event}#${v.questionIndex}`, event: msg.event, serverNow: msg.serverNow, receivedAt });
    }
    if (v.questionIndex >= 0) {
      let set = this.phases.get(v.questionIndex);
      if (!set) this.phases.set(v.questionIndex, (set = new Set()));
      set.add(v.phase);
    }
    if (v.phase === 'QUESTION_OPEN' && v.question && v.question.options.length > 0 && !this.scheduled.has(v.questionIndex)) {
      this.scheduled.add(v.questionIndex);
      const q = v.question;
      const delay = this.opts.minDelay + this.rng() * (this.opts.maxDelay - this.opts.minDelay);
      setTimeout(() => void this.answer(q), delay);
    }
    if (v.phase === 'REVEAL' && v.result && v.question) this.results.set(v.questionIndex, { result: v.result, question: v.question, feedback: v.feedback });
    if (v.phase === 'FINISHED') {
      this.finished = true;
      this.finalScore = v.me.score;
      this.finalRank = v.me.rank;
      this.finalFeedback = v.feedback;
    }
    if (v.phase === 'FINISHED' || v.phase === 'CANCELLED') this.ended = true;
  }

  private choose(q: PublicQuestion): string[] {
    const ids = q.options.map((o) => o.id);
    if (q.type !== 'multi') return [ids[Math.floor(this.rng() * ids.length)]];
    const picked = ids.filter(() => this.rng() < 0.5);
    return picked.length ? picked : [ids[Math.floor(this.rng() * ids.length)]];
  }

  private async answer(q: PublicQuestion): Promise<void> {
    const optionIds = this.choose(q);
    const submissionId = randomUUID();
    const payload = { sessionId: this.sessionId, questionIndex: q.index, optionIds, submissionId };
    try {
      const t0 = performance.now();
      const ack = await emitAck<AnswerAck | SocketError>(this.sock, 'player:answer', payload, 15_000);
      const ackMs = performance.now() - t0;
      if (!ack.ok) {
        this.errors.push(`Q${q.index + 1} answer rejected: ${ack.code} ${ack.message}`);
        return;
      }
      const record: BotAnswer = { optionIds, submissionId, ack, ackMs };
      this.answers.set(q.index, record);
      // Simulate a client retry after a flaky network: same submissionId must be idempotent.
      if (this.rng() < this.opts.retryRate) record.retry = await emitAck<AnswerAck | SocketError>(this.sock, 'player:answer', payload, 15_000);
    } catch (err) {
      this.errors.push(`Q${q.index + 1} answer failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

interface Check {
  name: string;
  ok: boolean;
  detail?: string;
}

function stats(label: string, values: readonly number[]): (string | number)[] {
  const f = (n: number) => (Number.isFinite(n) ? n.toFixed(1) : '-');
  return [label, values.length, f(percentile(values, 50)), f(percentile(values, 95)), f(values.length ? Math.max(...values) : Number.NaN)];
}

async function run(opts: Options): Promise<boolean> {
  const started = Date.now();
  const rng = makeRng(opts.seed);
  let server: LocalServer | undefined;
  const sockets: Socket[] = [];
  const bots: Bot[] = [];
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail?: string) => checks.push({ name, ok, detail });

  try {
    // ---------------------------------------------------------------- target
    let baseUrl: string;
    let sessionId: string;
    let pin: string;
    let host: HttpClient | null = null;
    let quizLabel = 'external session';

    if (!opts.url) {
      server = await startLocalServer({ countdownMs: opts.countdownMs, disableRateLimit: true });
      baseUrl = server.baseUrl;
      const seeded = await seedDemoData(server.app.ctx.db, server.app.ctx.storage);
      host = new HttpClient(baseUrl);
      expectStatus(await host.post('/api/auth/login', { email: DEMO_HOST.email, password: DEMO_PASSWORD }), 200, 'host login');
      const quizzes = expectStatus(await host.get<{ quizzes: QuizSummary[] }>('/api/quizzes'), 200, 'list quizzes').quizzes;
      const quiz = quizzes.find((q) => q.id === seeded.quizId);
      if (!quiz) throw new Error('seeded quiz not visible to the host');
      const created = expectStatus(await host.post<SessionCreated>(`/api/quizzes/${quiz.id}/sessions`, {}), 201, 'launch session');
      sessionId = created.sessionId;
      pin = created.pin;
      quizLabel = `in-process server ${baseUrl}, seeded "${DEMO_QUIZ_TITLE}" (${quiz.questionCount} questions)`;
    } else {
      baseUrl = opts.url;
      pin = opts.pin!;
      const lookup = await new HttpClient(baseUrl).get<JoinLookup>(`/api/join/${pin}`);
      const found = expectStatus(lookup, 200, `PIN ${pin} lookup`);
      if (!found.joinable) throw new Error(`Session for PIN ${pin} is not joinable (${found.reason ?? 'unknown'})`);
      sessionId = found.sessionId;
      quizLabel = `${baseUrl}, PIN ${pin} ("${found.quizTitle}")`;
      if (opts.hostEmail) {
        host = new HttpClient(baseUrl);
        expectStatus(await host.post('/api/auth/login', { email: opts.hostEmail, password: opts.hostPassword }), 200, 'host login');
      }
    }

    console.log(`Rally load test — ${opts.players} players · ${quizLabel}`);
    console.log(`seed ${opts.seed} · answer delay ${opts.minDelay}-${opts.maxDelay} ms · retry rate ${opts.retryRate}\n`);

    // ---------------------------------------------------------------- host
    let hostState: StateTracker<HostView> | null = null;
    let hostSock: Socket | null = null;
    if (host) {
      hostSock = await connectSocket(baseUrl, '/game', { cookie: host.cookie });
      sockets.push(hostSock);
      hostState = new StateTracker<HostView>(hostSock, 'host');
      const ack = await emitAck<{ ok: true } | SocketError>(hostSock, 'host:attach', { sessionId });
      if (!ack.ok) throw new Error(`host:attach failed: ${ack.code} ${ack.message}`);
      await hostState.wait((v) => v.phase === 'LOBBY', { what: 'LOBBY' });
    } else {
      console.log('No host credentials: waiting for the host to start and advance the game from the host screen.');
    }

    // ---------------------------------------------------------------- join
    const joinMs: number[] = [];
    const joinErrors: string[] = [];
    const joinStart = Date.now();
    await Promise.all(
      Array.from({ length: opts.players }, async (_, i) => {
        const nickname = `Bot ${String(i + 1).padStart(3, '0')}`;
        try {
          const sock = await connectSocket(baseUrl, '/game', { timeoutMs: 20_000 });
          sockets.push(sock);
          const bot = new Bot(nickname, sock, sessionId, makeRng(opts.seed + i + 1), opts);
          const t0 = performance.now();
          const ack = await emitAck<PlayerJoinOk | SocketError>(sock, 'player:join', { pin, nickname }, 20_000);
          joinMs.push(performance.now() - t0);
          if (!ack.ok) {
            joinErrors.push(`${nickname}: ${ack.code}`);
            return;
          }
          bot.playerId = ack.playerId;
          bots.push(bot);
        } catch (err) {
          joinErrors.push(`${nickname}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }),
    );
    const joinWall = Date.now() - joinStart;
    add(`${bots.length}/${opts.players} players joined`, bots.length === opts.players, joinErrors.slice(0, 5).join('; ') || undefined);
    if (joinErrors.some((e) => e.endsWith('rate_limited'))) {
      console.error('Joins were rate limited: run the target server with DISABLE_RATE_LIMIT=1 for single-machine load tests.');
    }
    if (bots.length === 0) throw new Error('no player could join');

    // ---------------------------------------------------------------- game
    const deadline = Date.now() + opts.timeoutMin * 60_000;
    let totalQuestions = 0;
    if (hostState && hostSock) {
      const lobby = await hostState.wait((v) => v.roster.length >= bots.length && v.roster.filter((r) => r.connected).length >= bots.length, {
        timeoutMs: 30_000,
        what: 'full roster',
      });
      totalQuestions = lobby.totalQuestions;
      const action = async (a: string) => {
        const ack = await emitAck<{ ok: true } | SocketError>(hostSock!, 'host:action', { sessionId, action: a });
        if (!ack.ok) throw new Error(`host:action ${a} failed: ${ack.code} ${ack.message}`);
      };
      for (let i = 0; i < totalQuestions; i++) {
        const mark = hostState.mark();
        await action(i === 0 ? 'start' : 'next');
        const open = await hostState.wait((v) => v.phase === 'QUESTION_OPEN' && v.questionIndex === i, { from: mark, timeoutMs: 30_000, what: `Q${i + 1} open` });
        const limit = (open.question!.durationSec + 15) * 1000;
        const revealed = await hostState.wait((v) => v.phase === 'REVEAL' && v.questionIndex === i, { from: mark, timeoutMs: limit, what: `Q${i + 1} reveal` });
        process.stdout.write(`Q${i + 1}/${totalQuestions} ${open.question!.type.padEnd(9)} answered ${revealed.reveal?.answeredCount}/${bots.length}\n`);
        await sleep(opts.revealMs);
        await action('show_leaderboard');
        await hostState.wait((v) => v.phase === 'LEADERBOARD' && v.questionIndex === i, { from: mark, timeoutMs: 30_000, what: `Q${i + 1} leaderboard` });
        await sleep(opts.boardMs);
      }
      await action('finish');
      await hostState.wait((v) => v.phase === 'FINISHED', { timeoutMs: 30_000, what: 'FINISHED' });
    }
    // Wait for every bot to see the end (a human-driven game ends whenever the host finishes it).
    while (!bots.every((b) => b.ended) && Date.now() < deadline) await sleep(100);
    const lastHost = hostState?.last();
    if (!totalQuestions) totalQuestions = Math.max(0, ...bots.flatMap((b) => [...b.phases.keys()].map((k) => k + 1)));
    const wall = Date.now() - started;

    // ---------------------------------------------------------------- checks
    const missingPhases = bots.filter(
      (b) => !b.finished || Array.from({ length: totalQuestions }, (_, i) => REQUIRED_PHASES.every((p) => b.phases.get(i)?.has(p))).includes(false),
    );
    add(
      `every player received ${REQUIRED_PHASES.join(', ')} for all ${totalQuestions} questions, then FINISHED`,
      missingPhases.length === 0,
      missingPhases.slice(0, 5).map((b) => b.nickname).join(', ') || undefined,
    );

    const botErrors = bots.flatMap((b) => b.errors.map((e) => `${b.nickname}: ${e}`));
    add('no rejected answers, disconnects or kicks', botErrors.length === 0, botErrors.slice(0, 5).join('; ') || undefined);

    const answerCount = bots.reduce((s, b) => s + b.answers.size, 0);
    const expectedAnswers = bots.length * totalQuestions;
    const dupAcks = bots.flatMap((b) => [...b.answers.values()].filter((a) => a.ack.duplicate));
    add(`${answerCount}/${expectedAnswers} answers accepted exactly once`, answerCount === expectedAnswers && dupAcks.length === 0);

    const retries = bots.flatMap((b) => [...b.answers.values()].filter((a) => a.retry));
    const badRetries = retries.filter((a) => !a.retry!.ok || !(a.retry as AnswerAck).duplicate || (a.retry as AnswerAck).responseMs !== a.ack.responseMs);
    add(`${retries.length} retried submissions acknowledged as duplicates`, badRetries.length === 0, badRetries.length ? `${badRetries.length} bad retries` : undefined);

    let recomputed = 0;
    let partialAnswers = 0;
    const scoreMismatches: string[] = [];
    for (const b of bots) {
      for (const [i, a] of b.answers) {
        const r = b.results.get(i);
        if (!r) {
          scoreMismatches.push(`${b.nickname} Q${i + 1}: no reveal`);
          continue;
        }
        const expected = scoreAnswer({
          type: r.question.type,
          selectedIds: a.optionIds,
          correctIds: r.result.correctOptionIds,
          optionCount: r.question.options.length,
          basePoints: r.question.points,
          durationMs: r.question.durationSec * 1000,
          responseMs: a.ack.responseMs,
        });
        recomputed++;
        if (expected.outcome === 'partial') partialAnswers++;
        if (expected.points !== r.result.pointsAwarded || expected.outcome !== r.result.outcome || r.result.answered !== true) {
          scoreMismatches.push(`${b.nickname} Q${i + 1}: ${r.result.pointsAwarded} (${r.result.outcome}) != ${expected.points} (${expected.outcome})`);
        }
      }
    }
    add(
      `server points + outcomes == independently recomputed (${recomputed} answers, ${partialAnswers} with multi-select partial credit)`,
      scoreMismatches.length === 0 && recomputed === answerCount,
      scoreMismatches.slice(0, 5).join('; ') || undefined,
    );

    // Streaks: fully correct extends, anything else (partial included) resets, polls are skipped.
    const streakMismatches: string[] = [];
    for (const b of bots) {
      let streak = 0;
      for (let i = 0; i < totalQuestions; i++) {
        const r = b.results.get(i);
        if (!r) {
          streakMismatches.push(`${b.nickname} Q${i + 1}: no reveal`);
          break;
        }
        if (r.question.type !== 'poll') streak = r.result.outcome === 'correct' ? streak + 1 : 0;
        if (r.feedback?.streak !== streak) {
          streakMismatches.push(`${b.nickname} Q${i + 1}: streak ${r.feedback?.streak} != ${streak}`);
          break;
        }
      }
    }
    add(`every phone's answer streak == recomputed from its revealed outcomes`, streakMismatches.length === 0, streakMismatches.slice(0, 5).join('; ') || undefined);

    const finalMismatch = bots.filter((b) => b.finalScore !== [...b.results.values()].reduce((s, r) => s + r.result.pointsAwarded, 0));
    add("each player's final score == sum of their awarded points", finalMismatch.length === 0, finalMismatch.slice(0, 5).map((b) => b.nickname).join(', ') || undefined);

    const botTotal = bots.reduce((s, b) => s + (b.finalScore ?? 0), 0);
    if (lastHost) {
      const standings = lastHost.standings ?? [];
      const hostTotal = standings.reduce((s, e) => s + e.score, 0);
      add(`host final standings: ${standings.length} players, total ${hostTotal}`, standings.length === bots.length && hostTotal === botTotal, `bots total ${botTotal}`);
      // Every phone's final rank / streak / next-rank gap is read off the same standings the host shows.
      const feedbackMismatches = bots.filter((b) => {
        const entry = standings.find((e) => e.playerId === b.playerId);
        const fb = b.finalFeedback;
        if (!entry || !fb) return true;
        const ahead = standings.filter((e) => e.score > entry.score);
        const target = ahead.length ? Math.min(...ahead.map((e) => e.score)) : null;
        const behind = target === null ? null : target - entry.score;
        return fb.rank !== entry.rank || b.finalRank !== entry.rank || fb.streak !== entry.streak || (fb.nextUp?.pointsBehind ?? null) !== behind || fb.playerCount !== bots.length;
      });
      add('final phone feedback (rank, streak, gap to the next rank) matches the host standings', feedbackMismatches.length === 0, feedbackMismatches.slice(0, 5).map((b) => b.nickname).join(', ') || undefined);
    }

    if (server) {
      const db = server.app.ctx.db;
      const row = db
        .prepare(
          `SELECT (SELECT COUNT(*) FROM answers WHERE session_id = ?) AS answers,
                  (SELECT COUNT(DISTINCT player_id || ':' || question_index) FROM answers WHERE session_id = ?) AS distinctAnswers,
                  (SELECT COALESCE(SUM(awarded_points), 0) FROM answers WHERE session_id = ?) AS awarded,
                  (SELECT COALESCE(SUM(total_score), 0) FROM players WHERE session_id = ?) AS totals,
                  (SELECT COALESCE(SUM(delta), 0) FROM score_events WHERE session_id = ?) AS events,
                  (SELECT COUNT(*) FROM score_events WHERE session_id = ?) AS eventCount`,
        )
        .get(sessionId, sessionId, sessionId, sessionId, sessionId, sessionId) as Record<string, number>;
      add(
        `DB: ${row.answers} answer rows, ${row.distinctAnswers} distinct (player, question), ${row.eventCount} score events`,
        row.answers === expectedAnswers && row.distinctAnswers === expectedAnswers && row.eventCount === expectedAnswers,
      );
      add(
        `DB: sum(players.total_score) ${row.totals} == sum(answers.awarded_points) ${row.awarded} == sum(score_events.delta) ${row.events}`,
        row.totals === row.awarded && row.awarded === row.events && row.totals === botTotal,
      );
    }

    // ---------------------------------------------------------------- metrics
    const ackMs = bots.flatMap((b) => [...b.answers.values()].map((a) => a.ackMs));
    const delivery = bots.flatMap((b) => b.deliveries.map((d) => d.receivedAt - d.serverNow));
    // Fan-out: for each phase broadcast, from the first server send to the LAST player's receipt.
    const groups = new Map<string, { firstSend: number; lastRecv: number; n: number }>();
    for (const d of bots.flatMap((b) => b.deliveries)) {
      const g = groups.get(d.key) ?? { firstSend: Infinity, lastRecv: -Infinity, n: 0 };
      g.firstSend = Math.min(g.firstSend, d.serverNow);
      g.lastRecv = Math.max(g.lastRecv, d.receivedAt);
      g.n++;
      groups.set(d.key, g);
    }
    const fanout = [...groups.values()].filter((g) => g.n === bots.length).map((g) => g.lastRecv - g.firstSend);

    console.log('\nLatency (ms)');
    console.log(
      table(
        ['metric', 'count', 'p50', 'p95', 'max'],
        [
          stats('join (emit -> ack)', joinMs),
          stats('answer (emit -> ack)', ackMs),
          stats('state delivery (server send -> player receipt)', delivery),
          stats(`broadcast fan-out (first send -> last of ${bots.length} players)`, fanout),
        ],
        ['l', 'r', 'r', 'r', 'r'],
      ),
    );
    if (opts.url) console.log('(external server: delivery/fan-out include any clock offset between this machine and the server)');
    const messages = bots.reduce((s, b) => s + b.messageCount, 0);
    console.log(
      `\n${bots.length} players · ${totalQuestions} questions · joins completed in ${joinWall} ms · ${messages} session_state messages received · ` +
        `total ${(wall / 1000).toFixed(1)} s · RSS ${(process.memoryUsage().rss / 1048576).toFixed(0)} MB`,
    );

    console.log('\nChecks');
    for (const c of checks) console.log(`${c.ok ? '✓' : '✗'} ${c.name}${!c.ok && c.detail ? ` — ${c.detail}` : ''}`);
    const ok = checks.every((c) => c.ok);
    console.log(ok ? '\nLOAD TEST PASSED' : '\nLOAD TEST FAILED');
    return ok;
  } finally {
    for (const b of bots) b.ended = true;
    for (const s of sockets) s.close();
    await server?.close().catch(() => undefined);
  }
}

let opts: Options;
try {
  opts = parseOptions();
} catch (err) {
  console.error(`${err instanceof Error ? err.message : String(err)}\n${USAGE}`);
  process.exit(2);
}

const watchdog = setTimeout(() => {
  console.error(`\nLOAD TEST FAILED: timed out after ${opts.timeoutMin} min`);
  process.exit(1);
}, opts.timeoutMin * 60_000 + 30_000);
watchdog.unref();

try {
  process.exitCode = (await run(opts)) ? 0 : 1;
} catch (err) {
  console.error(`\nLOAD TEST FAILED: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
}
