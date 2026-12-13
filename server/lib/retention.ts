/**
 * Player-data retention: delete old finished games together with their players (nicknames),
 * answers and score events (docs/DEPLOYMENT.md "Data retention").
 *
 *   npm run purge -- --older-than-days 90 [--dry-run]
 *
 * Works on every platform (no sqlite3 CLI needed) and does not depend on PRAGMA foreign_keys:
 * child rows are deleted explicitly, in one transaction. Safe to run while the server is up
 * (WAL mode); live sessions are never touched.
 */
import fs from 'node:fs';
import type { DB } from '../db/db.ts';
import { one, openDatabase, run, tx } from '../db/db.ts';
import { loadConfig } from '../config.ts';

export interface PurgeResult {
  sessions: number;
  players: number;
  answers: number;
  scoreEvents: number;
}

const ENDED_BEFORE = `SELECT id FROM game_sessions WHERE status <> 'active' AND ended_at IS NOT NULL AND ended_at < ?`;

/** Count what purgeEndedSessions() would delete. */
export function countEndedSessions(db: DB, cutoffMs: number): PurgeResult {
  const count = (table: string, column: string) =>
    one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${table} WHERE ${column} IN (${ENDED_BEFORE})`, cutoffMs)?.n ?? 0;
  return {
    sessions: count('game_sessions', 'id'),
    players: count('players', 'session_id'),
    answers: count('answers', 'session_id'),
    scoreEvents: count('score_events', 'session_id'),
  };
}

/** Delete every non-live session that ended before `cutoffMs`, with all of its player data. */
export function purgeEndedSessions(db: DB, cutoffMs: number): PurgeResult {
  return tx(db, () => {
    const del = (table: string, column: string) => Number(run(db, `DELETE FROM ${table} WHERE ${column} IN (${ENDED_BEFORE})`, cutoffMs).changes);
    const scoreEvents = del('score_events', 'session_id');
    const answers = del('answers', 'session_id');
    const players = del('players', 'session_id');
    const sessions = del('game_sessions', 'id');
    return { sessions, players, answers, scoreEvents };
  });
}

function main(argv: string[]): void {
  const at = argv.indexOf('--older-than-days');
  const days = at === -1 ? NaN : Number(argv[at + 1]);
  if (!Number.isFinite(days) || days < 0) {
    console.error('Usage: npm run purge -- --older-than-days <N> [--dry-run]');
    process.exit(2);
  }
  const { databasePath } = loadConfig();
  if (!fs.existsSync(databasePath)) {
    console.error(`No database at ${databasePath} (set DATABASE_PATH).`);
    process.exit(1);
  }
  const db = openDatabase(databasePath);
  try {
    const cutoff = Date.now() - days * 24 * 3600_000;
    const dryRun = argv.includes('--dry-run');
    const result = dryRun ? countEndedSessions(db, cutoff) : purgeEndedSessions(db, cutoff);
    console.log(
      `${dryRun ? 'Would delete' : 'Deleted'} ${result.sessions} game(s) that ended before ${new Date(cutoff).toISOString()}: ` +
        `${result.players} player(s), ${result.answers} answer(s), ${result.scoreEvents} score event(s).`,
    );
  } finally {
    db.close();
  }
}

if (import.meta.main) main(process.argv.slice(2));
