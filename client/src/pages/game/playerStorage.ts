/**
 * Player credentials kept in localStorage so a refreshed / reconnected phone can resume
 * (docs/ARCHITECTURE.md §8):
 *   rally:player:<sessionId>      → { playerId, reconnectToken, nickname }
 *   rally:lastSession:<pin>       → sessionId
 *   rally:pendingAnswer:<sessionId> → an answer that was sent but not yet acknowledged,
 *                                     resent with the SAME submissionId after a resume.
 * Every access is guarded: storage can be disabled (private mode, policies).
 */

export interface StoredPlayer {
  sessionId: string;
  playerId: string;
  reconnectToken: string;
  nickname: string;
}

export interface PendingAnswer {
  questionIndex: number;
  optionIds: string[];
  submissionId: string;
}

const playerKey = (sessionId: string) => `rally:player:${sessionId}`;
const lastSessionKey = (pin: string) => `rally:lastSession:${pin}`;
const pendingKey = (sessionId: string) => `rally:pendingAnswer:${sessionId}`;

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage full or disabled: the game still works, it just can't survive a refresh.
  }
}

function remove(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

function parse<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/** Stored credentials for the last session joined with this PIN, if any. */
export function loadPlayerForPin(pin: string): StoredPlayer | null {
  const sessionId = read(lastSessionKey(pin));
  if (!sessionId) return null;
  return loadPlayer(sessionId);
}

export function loadPlayer(sessionId: string): StoredPlayer | null {
  const data = parse<Partial<StoredPlayer>>(read(playerKey(sessionId)));
  if (!data || typeof data.playerId !== 'string' || typeof data.reconnectToken !== 'string') return null;
  return { sessionId, playerId: data.playerId, reconnectToken: data.reconnectToken, nickname: typeof data.nickname === 'string' ? data.nickname : '' };
}

export function savePlayer(pin: string, player: StoredPlayer): void {
  write(playerKey(player.sessionId), JSON.stringify({ playerId: player.playerId, reconnectToken: player.reconnectToken, nickname: player.nickname }));
  write(lastSessionKey(pin), player.sessionId);
}

/** Forget a player's credentials (kicked, ended, invalid token). */
export function clearPlayer(pin: string | null, sessionId: string): void {
  remove(playerKey(sessionId));
  remove(pendingKey(sessionId));
  if (pin && read(lastSessionKey(pin)) === sessionId) remove(lastSessionKey(pin));
}

export function loadPendingAnswer(sessionId: string): PendingAnswer | null {
  const data = parse<Partial<PendingAnswer>>(read(pendingKey(sessionId)));
  if (!data || typeof data.questionIndex !== 'number' || typeof data.submissionId !== 'string' || !Array.isArray(data.optionIds)) return null;
  return { questionIndex: data.questionIndex, submissionId: data.submissionId, optionIds: data.optionIds.filter((x): x is string => typeof x === 'string') };
}

export function savePendingAnswer(sessionId: string, pending: PendingAnswer | null): void {
  if (pending) write(pendingKey(sessionId), JSON.stringify(pending));
  else remove(pendingKey(sessionId));
}
