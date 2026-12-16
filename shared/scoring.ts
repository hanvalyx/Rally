/**
 * Transparent, server-authoritative scoring (masterplan §10).
 *
 *   speed = remaining / duration      (`remaining` from SERVER timestamps, clamped to [0, duration])
 *
 *   single / true-false / fully correct multi-select:
 *     correct:   points = round(base * (0.5 + 0.5 * speed))
 *     incorrect / unanswered: 0
 *   poll: 0 (unscored)
 *
 *   multi-select partial credit (scoreAnswer): K correct options, W wrong options in the question,
 *   c correct and w wrong options picked:
 *     accuracy = clamp(c/K - (W > 0 ? w/W : 0), 0, 1)
 *     accuracy = 1      → full credit (the formula above)
 *     0 < accuracy < 1  → 'partial': points = round(base * 0.5 * accuracy * (0.75 + 0.25 * speed))
 *     accuracy = 0      → 'incorrect', 0 points
 *   A partial answer always earns less than base * 0.5, the slowest full-credit score, so accuracy
 *   beats speed; picking every option scores 0 whenever the question has a wrong option.
 */
import type { AnswerOutcome, LeaderboardEntry, QuestionType } from './types.ts';

export interface PointsInput {
  basePoints: number;
  durationMs: number;
  /** ms between question open and server receipt of the answer */
  responseMs: number;
  correct: boolean | null;
}

export function computePoints({ basePoints, durationMs, responseMs, correct }: PointsInput): number {
  if (correct !== true) return 0;
  if (basePoints <= 0 || durationMs <= 0) return 0;
  const remaining = Math.min(durationMs, Math.max(0, durationMs - responseMs));
  return Math.round(basePoints * (0.5 + (0.5 * remaining) / durationMs));
}

/**
 * Returns true/false for scored questions, null for unscored polls.
 * Selected ids are de-duplicated before comparison; callers must still reject
 * ids that do not belong to the question.
 */
export function isAnswerCorrect(type: QuestionType, selectedIds: readonly string[], correctIds: readonly string[]): boolean | null {
  if (type === 'poll') return null;
  const selected = new Set(selectedIds);
  const correct = new Set(correctIds);
  if (correct.size === 0) return false;
  if (type === 'single' || type === 'truefalse') {
    if (selected.size !== 1) return false;
    const [only] = selected;
    return correct.has(only);
  }
  // multi: exact set match
  if (selected.size !== correct.size) return false;
  for (const id of selected) if (!correct.has(id)) return false;
  return true;
}

/** What a selection contains, judged against the answer key (ids de-duplicated). */
export interface SelectionCounts {
  /** Correct options picked. */
  correctSelected: number;
  /** Correct options to find: K for multi-select, 1 for single / true-false, 0 for polls. */
  correctTotal: number;
  /** Options picked that are not correct. */
  wrongSelected: number;
}

export function countSelection(type: QuestionType, selectedIds: readonly string[], correctIds: readonly string[]): SelectionCounts {
  if (type === 'poll') return { correctSelected: 0, correctTotal: 0, wrongSelected: 0 };
  const correct = new Set(correctIds);
  let correctSelected = 0;
  let wrongSelected = 0;
  for (const id of new Set(selectedIds)) {
    if (correct.has(id)) correctSelected++;
    else wrongSelected++;
  }
  // single / true-false: "0 or 1 of 1" (one right answer to pick).
  const correctTotal = type === 'multi' ? correct.size : Math.min(1, correct.size);
  return { correctSelected: Math.min(correctSelected, correctTotal), correctTotal, wrongSelected };
}

export interface AnswerScoreInput {
  type: QuestionType;
  selectedIds: readonly string[];
  correctIds: readonly string[];
  /** Number of options in the question (correct + wrong). */
  optionCount: number;
  basePoints: number;
  durationMs: number;
  /** ms between question open and server receipt of the answer */
  responseMs: number;
}

export interface AnswerScore extends SelectionCounts {
  /** How the (submitted) answer is judged; 'no_answer' is decided by the caller. */
  outcome: Exclude<AnswerOutcome, 'no_answer'>;
  /** Credit for the selection, 0–1 (1 = fully correct). Always 0 for polls. */
  accuracy: number;
  points: number;
}

/** remaining / duration, clamped to [0, 1] (0 for a degenerate duration). */
function speedOf(durationMs: number, responseMs: number): number {
  if (!(durationMs > 0)) return 0;
  const remaining = Math.min(durationMs, Math.max(0, durationMs - responseMs));
  return remaining / durationMs;
}

/**
 * Judge and score one submitted answer (see the header for the formula). Single-answer,
 * true/false and poll scoring is exactly computePoints() / isAnswerCorrect(); multi-select
 * earns partial credit. Callers must reject option ids that do not belong to the question.
 */
export function scoreAnswer(input: AnswerScoreInput): AnswerScore {
  const { type, selectedIds, correctIds, basePoints, durationMs, responseMs } = input;
  const counts = countSelection(type, selectedIds, correctIds);
  if (type === 'poll') return { outcome: 'poll', accuracy: 0, points: 0, ...counts };

  const full = (): AnswerScore => ({
    outcome: 'correct',
    accuracy: 1,
    points: computePoints({ basePoints, durationMs, responseMs, correct: true }),
    ...counts,
  });
  const none = (): AnswerScore => ({ outcome: 'incorrect', accuracy: 0, points: 0, ...counts });

  if (type !== 'multi') return isAnswerCorrect(type, selectedIds, correctIds) ? full() : none();

  const K = counts.correctTotal;
  if (K === 0) return none();
  const c = counts.correctSelected;
  const w = counts.wrongSelected;
  // W = wrong options in the question (w can only exceed it if the caller skipped id validation).
  const W = Math.max(input.optionCount - K, w);
  const accuracy = Math.min(1, Math.max(0, c / K - (W > 0 ? w / W : 0)));
  if (accuracy >= 1) return full();
  if (accuracy <= 0) return none();
  const points = basePoints > 0 && durationMs > 0 ? Math.round(basePoints * 0.5 * accuracy * (0.75 + 0.25 * speedOf(durationMs, responseMs))) : 0;
  return { outcome: 'partial', accuracy, points, ...counts };
}

export interface RankInput {
  playerId: string;
  nickname: string;
  score: number;
}

/**
 * Deterministic display order: score desc, then nickname (lower-cased, code-point
 * order — independent of locale/ICU), then playerId. Ranks use competition ranking:
 * equal scores share a rank and the next distinct score skips ("1, 1, 3").
 */
export function compareForDisplay(a: RankInput, b: RankInput): number {
  if (b.score !== a.score) return b.score - a.score;
  const an = a.nickname.toLowerCase();
  const bn = b.nickname.toLowerCase();
  if (an !== bn) return an < bn ? -1 : 1;
  return a.playerId < b.playerId ? -1 : a.playerId > b.playerId ? 1 : 0;
}

export function rankPlayers<T extends RankInput>(players: readonly T[]): (T & { rank: number })[] {
  const sorted = [...players].sort(compareForDisplay);
  const out: (T & { rank: number })[] = [];
  let lastScore: number | null = null;
  let lastRank = 0;
  sorted.forEach((p, i) => {
    const rank = lastScore !== null && p.score === lastScore ? lastRank : i + 1;
    lastScore = p.score;
    lastRank = rank;
    out.push({ ...p, rank });
  });
  return out;
}

export function buildLeaderboard(
  players: readonly RankInput[],
  previousRanks: ReadonlyMap<string, number>,
  lastPoints: ReadonlyMap<string, number>,
  /** Current answer streak per player (default 0). */
  streaks: ReadonlyMap<string, number> = new Map(),
): LeaderboardEntry[] {
  return rankPlayers(players).map((p) => ({
    playerId: p.playerId,
    nickname: p.nickname,
    score: p.score,
    rank: p.rank,
    previousRank: previousRanks.get(p.playerId) ?? null,
    lastPoints: lastPoints.get(p.playerId) ?? 0,
    streak: streaks.get(p.playerId) ?? 0,
  }));
}

/** Streak state after a run of questions (PlayerFeedback.streak / bestStreak / streakLost). */
export interface StreakState {
  streak: number;
  bestStreak: number;
  /** The streak the latest question ended, when it was 2 or more; else 0. */
  streakLost: number;
}

export const EMPTY_STREAK: Readonly<StreakState> = { streak: 0, bestStreak: 0, streakLost: 0 };

/**
 * Advance a streak by one locked question: a FULLY correct answer extends it; partial credit,
 * a wrong answer or no answer ends it; polls neither extend nor end it.
 */
export function nextStreak(prev: Readonly<StreakState>, type: QuestionType, outcome: AnswerOutcome): StreakState {
  if (type === 'poll') return { streak: prev.streak, bestStreak: prev.bestStreak, streakLost: 0 };
  if (outcome === 'correct') {
    const streak = prev.streak + 1;
    return { streak, bestStreak: Math.max(prev.bestStreak, streak), streakLost: 0 };
  }
  return { streak: 0, bestStreak: prev.bestStreak, streakLost: prev.streak >= 2 ? prev.streak : 0 };
}
