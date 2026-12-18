/**
 * Role-specific views (HostView / DisplayView / PlayerView) built from session state.
 *
 * Secrecy rule: correctness (`isCorrect`, `correctOptionIds`, explanation, the player's result and
 * feedback) is only ever copied into a view in REVEAL / LEADERBOARD / FINISHED. PublicQuestion /
 * PublicOption are built field-by-field so snapshot fields can never leak by accident; during the
 * countdown the question carries its prompt and image (with the image framing) but NO options.
 */
import { DEFAULT_CAST } from '../../shared/cast.ts';
import { LEADERBOARD_SIZE, mediaUrl } from '../../shared/constants.ts';
import { resolveImageDisplay } from '../../shared/imageDisplay.ts';
import { buildLeaderboard, countSelection } from '../../shared/scoring.ts';
import { isScored } from '../../shared/validation.ts';
import type {
  CastMemberView,
  DisplayView,
  GamePhase,
  HostView,
  LeaderboardEntry,
  PlayerFeedback,
  PlayerResult,
  PlayerView,
  PublicQuestion,
  QuizSnapshot,
  RevealInfo,
  RosterPlayer,
  SnapshotQuestion,
  StageView,
  ThemeName,
} from '../../shared/types.ts';
import { answerOutcome, type AnswerRecord, type PlayerState, type SessionState } from './model.ts';

/** The subset of a GameSession the views need. */
export interface ViewSource {
  id: string;
  pin: string;
  theme: ThemeName;
  /** The session host's Christmas cast (public fields only; host + display views). */
  cast: readonly CastMemberView[];
  joinUrl: string;
  snapshot: QuizSnapshot;
  state: SessionState;
  players: ReadonlyMap<string, PlayerState>;
  answers: ReadonlyMap<string, AnswerRecord>;
  lastLockedIndex: number;
}

/**
 * The cast a game shows (StageView.cast, JoinLookup.cast), public fields only. Only Christmas games
 * show the cast, so only they carry the host's photo heads: a Classic game sends the default cartoon
 * cast, and no one with its PIN gets URLs of faces the game never displays. (A session's theme is
 * fixed at creation, so this never flips mid-game.)
 */
export function shownCast(theme: ThemeName, cast: readonly CastMemberView[]): CastMemberView[] {
  return (theme === 'christmas' ? cast : DEFAULT_CAST).map((m) => ({ slot: m.slot, name: m.name, costume: m.costume, headUrl: m.headUrl }));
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
    // Snapshots published before image settings existed have none: null = the original look.
    imageDisplay: q.imageDisplay ? resolveImageDisplay(q.imageDisplay) : null,
  };
}

/**
 * Rank facts for one player, read off the leaderboard everyone sees (`standings`: every active
 * player in display order), so all phones agree:
 *  - nextUp: the closest strictly higher score — its (competition) rank, the first nickname at that
 *    score in display order, and the gap (> 0); null when nobody is ahead.
 *  - leadBy: when the player is first and NOT tied, the gap to the next score; else null.
 */
export function standingFacts(standings: readonly LeaderboardEntry[], playerId: string): Pick<PlayerFeedback, 'nextUp' | 'leadBy'> {
  const me = standings.find((e) => e.playerId === playerId);
  if (!me) return { nextUp: null, leadBy: null };
  let ahead: LeaderboardEntry | null = null;
  for (const e of standings) {
    if (e.score <= me.score) break; // standings are sorted by score, highest first
    if (!ahead || e.score < ahead.score) ahead = e; // first entry of each lower score group
  }
  const nextUp = ahead ? { rank: ahead.rank, nickname: ahead.nickname, pointsBehind: ahead.score - me.score } : null;
  let leadBy: number | null = null;
  if (!ahead && !standings.some((e) => e.playerId !== me.playerId && e.score === me.score)) {
    const runnerUp = standings.find((e) => e.score < me.score);
    if (runnerUp) leadBy = me.score - runnerUp.score;
  }
  return { nextUp, leadBy };
}

/** Question visible in the current phase (prompt + image, no options, during the countdown). */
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
      // Fully correct answers only; multi-select partial credit is counted separately.
      correctCount: activeAnswers.filter((a) => a.correct === true).length,
      partialCount: activeAnswers.filter((a) => answerOutcome(question.type, a) === 'partial').length,
    };
  }

  // Live competition ranking over current (non-kicked) players.
  const previousRanks = new Map<string, number>();
  const lastPoints = new Map<string, number>();
  const streaks = new Map<string, number>();
  for (const p of active) {
    if (p.previousRank !== null) previousRanks.set(p.id, p.previousRank);
    lastPoints.set(p.id, p.lastPoints);
    streaks.set(p.id, p.streak);
  }
  const standings: LeaderboardEntry[] = buildLeaderboard(
    active.map((p) => ({ playerId: p.id, nickname: p.nickname, score: p.score })),
    previousRanks,
    lastPoints,
    streaks,
  );
  const rankById = new Map(standings.map((e) => [e.playerId, e.rank]));

  const stage: StageView = {
    theme: src.theme,
    cast: shownCast(src.theme, src.cast),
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
      const rank = masked ? p.previousRank : ranked && !p.kicked ? (rankById.get(p.id) ?? null) : null;
      let result: PlayerResult | null = null;
      let feedback: PlayerFeedback | null = null;
      if (revealed && question) {
        const correctIds = correctOptionIds(question);
        result = {
          correct: question.type === 'poll' ? null : answer?.correct === true,
          outcome: answerOutcome(question.type, answer),
          accuracy: question.type === 'poll' ? 0 : (answer?.accuracy ?? 0),
          ...countSelection(question.type, answer?.optionIds ?? [], correctIds),
          answered: !!answer,
          pointsAwarded: answer?.points ?? 0,
          correctOptionIds: correctIds,
          explanation: question.explanation,
        };
        if (!p.kicked) {
          // Everything below comes from the same standings the leaderboards show.
          const facts = rank !== null ? standingFacts(standings, p.id) : { nextUp: null, leadBy: null };
          feedback = {
            streak: p.streak,
            bestStreak: p.bestStreak,
            streakLost: p.streakLost,
            rank,
            previousRank: p.previousRank,
            rankDelta: rank !== null && p.previousRank !== null ? p.previousRank - rank : null,
            nextUp: facts.nextUp,
            leadBy: facts.leadBy,
            playerCount: active.length,
            questionsLeft: phase === 'FINISHED' ? 0 : Math.max(0, src.snapshot.questions.length - state.currentIndex - 1),
          };
        }
      }
      return {
        role: 'player',
        theme: src.theme,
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
          rank,
          previousRank: masked ? null : p.previousRank,
        },
        myAnswer: answer ? { optionIds: [...answer.optionIds], responseMs: answer.responseMs } : null,
        result,
        leaderboardTop: showBoard ? standings.slice(0, LEADERBOARD_SIZE.phone) : null,
        feedback,
      };
    },

    standings,
  };
}

export type ViewSet = ReturnType<typeof createViewSet>;
