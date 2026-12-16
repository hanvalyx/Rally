/**
 * Post-game (or in-progress) results built straight from the DB: standings, per-question
 * stats and the CSV export. The DB is authoritative after every lock, so this works for live,
 * finished and evicted sessions alike.
 */
import type { DB } from '../db/db.ts';
import { buildLeaderboard } from '../../shared/scoring.ts';
import type { QuestionStats, QuizSnapshot, SessionResults } from '../../shared/types.ts';
import { answerOutcome } from './model.ts';
import {
  getSnapshotContent,
  lastLockedIndexFor,
  loadAllAnswers,
  loadPlayers,
  loadScoreEvents,
  rankHistory,
  rowToState,
  streakHistory,
  type ScoreEventRow,
  type SessionRow,
} from './repo.ts';

export interface ResultsBundle {
  results: SessionResults;
  snapshot: QuizSnapshot;
  /** playerId -> questionIndex -> score event */
  events: Map<string, Map<number, ScoreEventRow>>;
}

export function buildSessionResults(db: DB, row: SessionRow): ResultsBundle | null {
  const snapshot = getSnapshotContent(db, row.snapshot_id);
  if (!snapshot) return null;
  const state = rowToState(row);
  const players = loadPlayers(db, row.id);
  const active = players.filter((p) => p.kicked === 0);
  const activeIds = new Set(active.map((p) => p.id));
  const events = loadScoreEvents(db, row.id);
  const lastLockedIndex = lastLockedIndexFor(state, events);
  const { previousRanks, lastPoints } = rankHistory(players, events, lastLockedIndex);
  const streaks = streakHistory(events, (i) => snapshot.questions[i]?.type, lastLockedIndex);

  const standings = buildLeaderboard(
    active.map((p) => ({ playerId: p.id, nickname: p.nickname, score: p.total_score })),
    previousRanks,
    lastPoints,
    new Map([...streaks].map(([id, s]) => [id, s.streak])),
  );

  const answers = loadAllAnswers(db, row.id).filter((a) => activeIds.has(a.playerId));
  const questions: QuestionStats[] = snapshot.questions.map((q, index) => {
    const qa = answers.filter((a) => a.questionIndex === index);
    const counts: Record<string, number> = Object.fromEntries(q.options.map((o) => [o.id, 0]));
    for (const a of qa) for (const id of a.optionIds) if (id in counts) counts[id] += 1;
    return {
      index,
      questionId: q.id,
      prompt: q.prompt,
      type: q.type,
      answeredCount: qa.length,
      correctCount: qa.filter((a) => a.correct === true).length,
      partialCount: qa.filter((a) => answerOutcome(q.type, a) === 'partial').length,
      averageResponseMs: qa.length ? Math.round(qa.reduce((sum, a) => sum + a.responseMs, 0) / qa.length) : null,
      counts,
      options: q.options.map((o) => ({ id: o.id, text: o.text, isCorrect: o.isCorrect })),
    };
  });

  const byPlayer = new Map<string, Map<number, ScoreEventRow>>();
  for (const e of events) {
    let m = byPlayer.get(e.player_id);
    if (!m) byPlayer.set(e.player_id, (m = new Map()));
    m.set(e.question_index, e);
  }

  return {
    snapshot,
    events: byPlayer,
    results: {
      sessionId: row.id,
      quizTitle: snapshot.title,
      status: row.status,
      phase: row.phase,
      createdAt: row.created_at,
      endedAt: row.ended_at,
      playerCount: active.length,
      standings,
      questions,
    },
  };
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

/**
 * One CSV cell. Text that a spreadsheet could interpret as a formula (= + - @, tab, CR)
 * is prefixed with an apostrophe; cells containing separators/quotes/newlines are quoted.
 */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return String(value);
  let s = value;
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function toCsv(rows: readonly (readonly (string | number | null | undefined)[])[]): string {
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/**
 * rank, nickname, score, fully correct count, points per question (blank = question not scored for
 * that player), then the partial-credit count (multi-select). `Partial` is the LAST column so the
 * pre-partial-credit layout (Rank, Nickname, Score, Correct, Q1…Qn) keeps its column positions for
 * spreadsheets/scripts that read the export by position.
 */
export function resultsCsv(bundle: ResultsBundle): string {
  const { results, snapshot, events } = bundle;
  const header = ['Rank', 'Nickname', 'Score', 'Correct', ...snapshot.questions.map((_, i) => `Q${i + 1}`), 'Partial'];
  const rows = results.standings.map((e) => {
    const pe = events.get(e.playerId) ?? new Map<number, ScoreEventRow>();
    const correct = [...pe.values()].filter((ev) => ev.reason === 'correct').length;
    const partial = [...pe.values()].filter((ev) => ev.reason === 'partial').length;
    return [e.rank, e.nickname, e.score, correct, ...snapshot.questions.map((_, i) => pe.get(i)?.delta ?? null), partial];
  });
  return toCsv([header, ...rows]);
}
