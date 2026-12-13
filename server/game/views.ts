/**
 * Role-specific views (HostView / DisplayView / PlayerView) built from session state.
 *
 * Secrecy rule: correctness (`isCorrect`, `correctOptionIds`, explanation) is only ever
 * copied into a view in REVEAL / LEADERBOARD / FINISHED. PublicQuestion/PublicOption are
 * built field-by-field so snapshot fields can never leak by accident.
 */
import { LEADERBOARD_SIZE, mediaUrl } from '../../shared/constants.ts';
import { buildLeaderboard } from '../../shared/scoring.ts';
import { isScored } from '../../shared/validation.ts';
import type {
  DisplayView,
  GamePhase,
  HostView,
  LeaderboardEntry,
  PlayerResult,
  PlayerView,
  PublicQuestion,
  QuizSnapshot,
  RevealInfo,
  RosterPlayer,
  SnapshotQuestion,
  StageView,
} from '../../shared/types.ts';
import type { AnswerRecord, PlayerState, SessionState } from './model.ts';

/** The subset of a GameSession the views need. */
export interface ViewSource {
  id: string;
  pin: string;
  joinUrl: string;
  snapshot: QuizSnapshot;
  state: SessionState;
  players: ReadonlyMap<string, PlayerState>;
  answers: ReadonlyMap<string, AnswerRecord>;
  lastLockedIndex: number;
}

const REVEAL_PHASES: readonly GamePhase[] = ['REVEAL', 'LEADERBOARD', 'FINISHED'];
const LEADERBOARD_PHASES: readonly GamePhase[] = ['LEADERBOARD', 'FINISHED'];

export function isRevealPhase(phase: GamePhase): boolean {
  return REVEAL_PHASES.includes(phase);
}

export function isLeaderboardPhase(phase: GamePhase): boolean {
  return LEADERBOARD_PHASES.includes(phase);
}

export function correctOptionIds(q: SnapshotQuestion): string[] {
  return q.options.filter((o) => o.isCorrect).map((o) => o.id);
}

export function toPublicQuestion(q: SnapshotQuestion, index: number, total: number, withOptions: boolean): PublicQuestion {
  return {
    id: q.id,
    index,
    total,
    type: q.type,
    prompt: q.prompt,
    imageUrl: mediaUrl(q.imageKey),
    imageAlt: q.imageAlt,
    durationSec: q.durationSec,
    points: q.points,
    scored: isScored(q.type),
    options: withOptions
      ? q.options.map((o) => ({ id: o.id, text: o.text, imageUrl: mediaUrl(o.imageKey), imageAlt: o.imageAlt }))
      : [],
  };
}

/** Question visible in the current phase (prompt only during the countdown). */
function visibleQuestion(src: ViewSource): PublicQuestion | null {
  const { phase, pausedFrom, currentIndex } = src.state;
  const q = src.snapshot.questions[currentIndex];
  if (!q || phase === 'LOBBY' || phase === 'CANCELLED') return null;
  const countingDown = phase === 'COUNTDOWN' || (phase === 'PAUSED' && pausedFrom === 'COUNTDOWN');
  return toPublicQuestion(q, currentIndex, src.snapshot.questions.length, !countingDown);
}

/**
 * Builds every view for one broadcast. Shared pieces (leaderboard, reveal, stage fields)
 * are computed once and reused for each player view.
 */
export function createViewSet(src: ViewSource) {
  const { state } = src;
  const phase = state.phase;
  const question = src.snapshot.questions[state.currentIndex] ?? null;
  const active = [...src.players.values()].filter((p) => !p.kicked);
  const activeIds = new Set(active.map((p) => p.id));
  const activeAnswers = [...src.answers.values()].filter((a) => activeIds.has(a.playerId) && a.questionIndex === state.currentIndex);
  const revealed = isRevealPhase(phase) && question !== null;
  const showBoard = isLeaderboardPhase(phase);

  let reveal: RevealInfo | null = null;
  if (revealed && question) {
    const counts: Record<string, number> = Object.fromEntries(question.options.map((o) => [o.id, 0]));
    for (const a of activeAnswers) for (const id of a.optionIds) if (id in counts) counts[id] += 1;
    reveal = {
      correctOptionIds: correctOptionIds(question),
      explanation: question.explanation,
      counts,
      answeredCount: activeAnswers.length,
      correctCount: activeAnswers.filter((a) => a.correct === true).length,
    };
  }

  // Live competition ranking over current (non-kicked) players.
  const previousRanks = new Map<string, number>();
  const lastPoints = new Map<string, number>();
  for (const p of active) {
    if (p.previousRank !== null) previousRanks.set(p.id, p.previousRank);
    lastPoints.set(p.id, p.lastPoints);
  }
  const standings: LeaderboardEntry[] = buildLeaderboard(
    active.map((p) => ({ playerId: p.id, nickname: p.nickname, score: p.score })),
    previousRanks,
    lastPoints,
  );
  const rankById = new Map(standings.map((e) => [e.playerId, e.rank]));

  const stage: StageView = {
    sessionId: src.id,
    pin: src.pin,
    joinUrl: src.joinUrl,
    quizTitle: src.snapshot.title,
    phase,
    pausedFrom: phase === 'PAUSED' ? state.pausedFrom : null,
    questionIndex: state.currentIndex,
    totalQuestions: src.snapshot.questions.length,
    question: visibleQuestion(src),
    countdownEndsAt: phase === 'COUNTDOWN' ? state.countdownEndsAt : null,
    deadline: phase === 'QUESTION_OPEN' ? state.deadline : null,
    pausedRemainingMs: phase === 'PAUSED' ? state.pausedRemainingMs : null,
    answeredCount: activeAnswers.length,
    playerCount: active.length,
    reveal,
    leaderboard: showBoard ? standings.slice(0, LEADERBOARD_SIZE.stage) : null,
    // Only players who scored can stand on the podium; [] = nobody scored (e.g. a poll-only quiz).
    podium: phase === 'FINISHED' ? standings.filter((e) => e.rank <= LEADERBOARD_SIZE.podium && e.score > 0) : null,
    joinLocked: state.joinLocked,
  };

  return {
    host(): HostView {
      const roster: RosterPlayer[] = active.map((p) => ({
        playerId: p.id,
        nickname: p.nickname,
        connected: p.sockets.size > 0,
        score: p.score,
        answered: src.answers.has(p.id),
      }));
      return { ...stage, role: 'host', roster, standings: showBoard ? standings : null };
    },

    display(): DisplayView {
      return { ...stage, role: 'display' };
    },

    player(p: PlayerState): PlayerView {
      const answer = src.answers.get(p.id);
      // Points are committed at lock but must stay hidden until REVEAL (ANSWER_LOCKED is transient).
      const masked = phase === 'ANSWER_LOCKED' && src.lastLockedIndex === state.currentIndex;
      const ranked = p.lastRank !== null || showBoard;
      let result: PlayerResult | null = null;
      if (revealed && question) {
        result = {
          correct: question.type === 'poll' ? null : answer?.correct === true,
          answered: !!answer,
          pointsAwarded: answer?.points ?? 0,
          correctOptionIds: correctOptionIds(question),
          explanation: question.explanation,
        };
      }
      return {
        role: 'player',
        sessionId: src.id,
        quizTitle: src.snapshot.title,
        phase,
        pausedFrom: stage.pausedFrom,
        questionIndex: state.currentIndex,
        totalQuestions: stage.totalQuestions,
        question: stage.question,
        countdownEndsAt: stage.countdownEndsAt,
        deadline: stage.deadline,
        pausedRemainingMs: stage.pausedRemainingMs,
        playerCount: active.length,
        me: {
          playerId: p.id,
          nickname: p.nickname,
          score: masked ? p.score - p.lastPoints : p.score,
          rank: masked ? p.previousRank : ranked && !p.kicked ? (rankById.get(p.id) ?? null) : null,
          previousRank: masked ? null : p.previousRank,
        },
        myAnswer: answer ? { optionIds: [...answer.optionIds], responseMs: answer.responseMs } : null,
        result,
        leaderboardTop: showBoard ? standings.slice(0, LEADERBOARD_SIZE.phone) : null,
      };
    },

    standings,
  };
}

export type ViewSet = ReturnType<typeof createViewSet>;
