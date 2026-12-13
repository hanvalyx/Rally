/**
 * Game session state machine (masterplan §9).
 *
 *   LOBBY -start-> COUNTDOWN -countdown_elapsed-> QUESTION_OPEN -close-> ANSWER_LOCKED
 *     -reveal-> REVEAL -show_leaderboard-> LEADERBOARD -next-> COUNTDOWN (loop)
 *                                                      -finish-> FINISHED (podium)
 *   COUNTDOWN | QUESTION_OPEN -pause-> PAUSED -resume-> (phase it was paused from)
 *   any non-terminal -cancel-> CANCELLED
 *
 * The masterplan's NEXT_QUESTION step is the LEADERBOARD -next-> COUNTDOWN transition.
 * 'close' is triggered by the deadline, by every connected player having answered, or by the host.
 * 'reveal' is fired by the server immediately after scores are committed on lock.
 * 'next' requires another question; 'finish' is always allowed from LEADERBOARD (end early -> podium).
 */
import type { GamePhase } from './types.ts';

export type GameAction =
  | 'start'
  | 'countdown_elapsed'
  | 'close'
  | 'reveal'
  | 'show_leaderboard'
  | 'next'
  | 'finish'
  | 'pause'
  | 'resume'
  | 'cancel';

export const TERMINAL_PHASES: readonly GamePhase[] = ['FINISHED', 'CANCELLED'];

const TABLE: Record<GamePhase, Partial<Record<GameAction, GamePhase>>> = {
  LOBBY: { start: 'COUNTDOWN', cancel: 'CANCELLED' },
  COUNTDOWN: { countdown_elapsed: 'QUESTION_OPEN', pause: 'PAUSED', cancel: 'CANCELLED' },
  QUESTION_OPEN: { close: 'ANSWER_LOCKED', pause: 'PAUSED', cancel: 'CANCELLED' },
  ANSWER_LOCKED: { reveal: 'REVEAL', cancel: 'CANCELLED' },
  REVEAL: { show_leaderboard: 'LEADERBOARD', cancel: 'CANCELLED' },
  LEADERBOARD: { next: 'COUNTDOWN', finish: 'FINISHED', cancel: 'CANCELLED' },
  PAUSED: { cancel: 'CANCELLED' }, // 'resume' handled specially (returns to pausedFrom)
  FINISHED: {},
  CANCELLED: {},
};

export interface TransitionContext {
  /** Phase PAUSED was entered from (required for 'resume'). */
  pausedFrom?: GamePhase | null;
  /** Whether a question exists after the current one (required for 'next'). */
  hasMoreQuestions?: boolean;
}

/** Returns the next phase, or null when the action is not allowed in `phase`. */
export function nextPhase(phase: GamePhase, action: GameAction, ctx: TransitionContext = {}): GamePhase | null {
  if (phase === 'PAUSED' && action === 'resume') {
    const from = ctx.pausedFrom;
    return from === 'COUNTDOWN' || from === 'QUESTION_OPEN' ? from : null;
  }
  if (action === 'next' && !ctx.hasMoreQuestions) return null;
  return TABLE[phase][action] ?? null;
}

export function isTerminal(phase: GamePhase): boolean {
  return TERMINAL_PHASES.includes(phase);
}

/** Actions a host may trigger directly (others are server-internal). */
export const HOST_ACTIONS: readonly GameAction[] = ['start', 'close', 'show_leaderboard', 'next', 'finish', 'pause', 'resume', 'cancel'];

/** Phases in which new players may join (subject to the host's join lock). */
export function isJoinablePhase(phase: GamePhase): boolean {
  return !isTerminal(phase);
}
