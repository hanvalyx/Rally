import { describe, expect, it } from 'vitest';
import { HOST_ACTIONS, isJoinablePhase, isTerminal, nextPhase, type GameAction } from '../shared/machine.ts';
import type { GamePhase } from '../shared/types.ts';

const ALL_PHASES: GamePhase[] = ['LOBBY', 'COUNTDOWN', 'QUESTION_OPEN', 'ANSWER_LOCKED', 'REVEAL', 'LEADERBOARD', 'PAUSED', 'FINISHED', 'CANCELLED'];
const ALL_ACTIONS: GameAction[] = ['start', 'countdown_elapsed', 'close', 'reveal', 'show_leaderboard', 'next', 'finish', 'pause', 'resume', 'cancel'];

describe('nextPhase: allowed transitions', () => {
  const allowed: [GamePhase, GameAction, GamePhase][] = [
    ['LOBBY', 'start', 'COUNTDOWN'],
    ['COUNTDOWN', 'countdown_elapsed', 'QUESTION_OPEN'],
    ['QUESTION_OPEN', 'close', 'ANSWER_LOCKED'],
    ['ANSWER_LOCKED', 'reveal', 'REVEAL'],
    ['REVEAL', 'show_leaderboard', 'LEADERBOARD'],
    ['LEADERBOARD', 'finish', 'FINISHED'],
    ['COUNTDOWN', 'pause', 'PAUSED'],
    ['QUESTION_OPEN', 'pause', 'PAUSED'],
  ];
  it.each(allowed)('%s -%s-> %s', (from, action, to) => {
    expect(nextPhase(from, action)).toBe(to);
  });

  it('LEADERBOARD -next-> COUNTDOWN only when another question exists', () => {
    expect(nextPhase('LEADERBOARD', 'next', { hasMoreQuestions: true })).toBe('COUNTDOWN');
    expect(nextPhase('LEADERBOARD', 'next', { hasMoreQuestions: false })).toBeNull();
    expect(nextPhase('LEADERBOARD', 'next')).toBeNull();
  });

  it('finish is allowed from LEADERBOARD even when questions remain (end early)', () => {
    expect(nextPhase('LEADERBOARD', 'finish', { hasMoreQuestions: true })).toBe('FINISHED');
  });

  it('cancel is allowed from every non-terminal phase', () => {
    for (const phase of ALL_PHASES) {
      expect(nextPhase(phase, 'cancel')).toBe(isTerminal(phase) ? null : 'CANCELLED');
    }
  });

  it('resume returns to the phase PAUSED was entered from', () => {
    expect(nextPhase('PAUSED', 'resume', { pausedFrom: 'COUNTDOWN' })).toBe('COUNTDOWN');
    expect(nextPhase('PAUSED', 'resume', { pausedFrom: 'QUESTION_OPEN' })).toBe('QUESTION_OPEN');
    expect(nextPhase('PAUSED', 'resume', { pausedFrom: 'REVEAL' })).toBeNull();
    expect(nextPhase('PAUSED', 'resume', { pausedFrom: null })).toBeNull();
    expect(nextPhase('PAUSED', 'resume')).toBeNull();
  });
});

describe('nextPhase: disallowed transitions', () => {
  const disallowed: [GamePhase, GameAction][] = [
    ['LOBBY', 'next'],
    ['LOBBY', 'close'],
    ['LOBBY', 'show_leaderboard'],
    ['LOBBY', 'pause'],
    ['LOBBY', 'finish'],
    ['COUNTDOWN', 'start'],
    ['COUNTDOWN', 'close'],
    ['QUESTION_OPEN', 'show_leaderboard'],
    ['QUESTION_OPEN', 'reveal'],
    ['QUESTION_OPEN', 'finish'],
    ['ANSWER_LOCKED', 'show_leaderboard'],
    ['ANSWER_LOCKED', 'pause'],
    ['REVEAL', 'next'], // the leaderboard can never be skipped
    ['REVEAL', 'finish'],
    ['REVEAL', 'pause'],
    ['LEADERBOARD', 'close'],
    ['LEADERBOARD', 'pause'],
    ['PAUSED', 'start'],
    ['PAUSED', 'close'],
    ['PAUSED', 'pause'],
    ['QUESTION_OPEN', 'resume'],
  ];
  it.each(disallowed)('%s -%s-> null', (from, action) => {
    expect(nextPhase(from, action, { hasMoreQuestions: true, pausedFrom: 'QUESTION_OPEN' })).toBeNull();
  });

  it('terminal phases accept no action at all', () => {
    for (const phase of ['FINISHED', 'CANCELLED'] as GamePhase[]) {
      for (const action of ALL_ACTIONS) {
        expect(nextPhase(phase, action, { hasMoreQuestions: true, pausedFrom: 'QUESTION_OPEN' })).toBeNull();
      }
    }
  });
});

describe('machine helpers', () => {
  it('isTerminal / isJoinablePhase', () => {
    expect(ALL_PHASES.filter(isTerminal)).toEqual(['FINISHED', 'CANCELLED']);
    expect(ALL_PHASES.filter(isJoinablePhase)).toEqual(ALL_PHASES.filter((p) => !isTerminal(p)));
  });

  it('server-internal actions are not host actions', () => {
    expect(HOST_ACTIONS).not.toContain('countdown_elapsed');
    expect(HOST_ACTIONS).not.toContain('reveal');
    expect([...HOST_ACTIONS].sort()).toEqual(['cancel', 'close', 'finish', 'next', 'pause', 'resume', 'show_leaderboard', 'start']);
  });
});
