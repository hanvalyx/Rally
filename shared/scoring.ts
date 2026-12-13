/**
 * Transparent, server-authoritative scoring (masterplan §10).
 *
 *   correct:   points = round(base * (0.5 + 0.5 * remaining / duration))
 *   incorrect / unanswered / poll: 0
 *
 * `remaining` is computed from SERVER timestamps only and clamped to [0, duration].
 * Multi-select is all-or-nothing: the selected set must equal the correct set.
 */
import type { LeaderboardEntry, QuestionType } from './types.ts';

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
): LeaderboardEntry[] {
  return rankPlayers(players).map((p) => ({
    playerId: p.playerId,
    nickname: p.nickname,
    score: p.score,
    rank: p.rank,
    previousRank: previousRanks.get(p.playerId) ?? null,
    lastPoints: lastPoints.get(p.playerId) ?? 0,
  }));
}
