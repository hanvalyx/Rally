/**
 * Player feedback messages (enhancement 5). Pure functions that turn the facts the server sends
 * with a PlayerView (`result`, `feedback`, `leaderboardTop`) into the short lines a phone shows
 * after a question: the outcome (incl. multi-select partial credit), answer streaks, rank
 * changes, the gap to the next rank or the lead, and one encouraging line.
 *
 * Where they appear (PlayerScreens): REVEAL = outcome + points + streak; LEADERBOARD = rank change,
 * chase / lead, encouragement; FINISHED = the final placement plus at most one line. Never while a
 * question is open (`feedbackPhase()` is the guard).
 *
 * Every message is built from real game data with the same rules for every player. Where a message
 * has several wordings, the choice is seeded from sessionId + questionIndex + playerId, so a
 * refresh (or a reconnect) shows exactly the same text.
 *
 * Icons are names (rendered as SVGs by the screens) — never emoji.
 */
import type { AnswerOutcome, GamePhase, PlayerFeedback, PlayerResult, PlayerView } from '../../../shared/types.ts';
import { formatOrdinal, pluralize } from '../ui/format.ts';

export type FeedbackIcon = 'flame' | 'flame-out' | 'up' | 'down' | 'hold' | 'target' | 'crown' | 'sparkle' | 'trophy';
export type FeedbackTone = 'good' | 'bad' | 'flare' | 'neutral';
export type FeedbackKind = 'streak' | 'streak_lost' | 'rank' | 'chase' | 'lead' | 'encourage' | 'best_streak' | 'final';

export interface FeedbackMessage {
  kind: FeedbackKind;
  text: string;
  icon: FeedbackIcon;
  tone: FeedbackTone;
}

/** Streak length that earns the flame badge on the projector leaderboard. */
export const BADGE_STREAK = 3;
/** Streak length that is "on fire". */
export const ON_FIRE_STREAK = 5;
/** Points one question is assumed to be worth when the current question gives no hint. */
const DEFAULT_QUESTION_POINTS = 1000;

/** Phases in which phones show personal feedback. */
export function feedbackPhase(phase: GamePhase): boolean {
  return phase === 'REVEAL' || phase === 'LEADERBOARD' || phase === 'FINISHED';
}

// ---------------------------------------------------------------------------
// Deterministic wording
// ---------------------------------------------------------------------------

/** FNV-1a hash of "sessionId:questionIndex:playerId" (unsigned 32-bit). */
export function feedbackSeed(sessionId: string, questionIndex: number, playerId: string): number {
  const s = `${sessionId}:${questionIndex}:${playerId}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function pickVariant<T>(variants: readonly T[], seed: number): T {
  return variants[seed % variants.length];
}

function seedOf(view: PlayerView): number {
  return feedbackSeed(view.sessionId, view.questionIndex, view.me.playerId);
}

// ---------------------------------------------------------------------------
// Outcome (REVEAL headline)
// ---------------------------------------------------------------------------

/** How the latest answer was judged (falls back to `correct` / `answered` for older views). */
export function outcomeOf(result: PlayerResult, scored = true): AnswerOutcome {
  if (result.correct === null || !scored) return 'poll';
  switch (result.outcome) {
    case 'correct':
    case 'partial':
    case 'incorrect':
    case 'no_answer':
    case 'poll':
      return result.outcome;
    default:
      if (!result.answered) return 'no_answer';
      return result.correct ? 'correct' : 'incorrect';
  }
}

export interface OutcomeSummary {
  outcome: AnswerOutcome;
  title: string;
  /** Second line, e.g. "1 of 2 correct · 1 wrong pick"; null when there is nothing to add. */
  detail: string | null;
}

export function outcomeSummary(result: PlayerResult, scored = true): OutcomeSummary {
  const outcome = outcomeOf(result, scored);
  const c = result.correctSelected ?? 0;
  const k = result.correctTotal ?? 0;
  const w = result.wrongSelected ?? 0;
  switch (outcome) {
    case 'correct':
      return { outcome, title: 'Correct!', detail: k === 2 ? 'You found both correct answers' : k > 2 ? `You found all ${k} correct answers` : null };
    case 'partial':
      return {
        outcome,
        title: 'Partly right!',
        detail: `${c} of ${k} correct${w > 0 ? ` · ${pluralize(w, 'wrong pick')}` : ''}`,
      };
    case 'incorrect':
      return {
        outcome,
        title: 'Not quite',
        // Multi-select: some right picks, but the wrong ones cancelled the credit out.
        detail: c > 0 && w > 0 ? `${c} of ${k} correct, but the wrong ${w === 1 ? 'pick' : 'picks'} cancelled it out` : null,
      };
    case 'no_answer':
      return { outcome, title: 'No answer', detail: 'Time ran out before you answered.' };
    default:
      return { outcome: 'poll', title: 'Thanks for voting!', detail: 'Polls have no right answer and no points.' };
  }
}

// ---------------------------------------------------------------------------
// Streak (REVEAL)
// ---------------------------------------------------------------------------

/** Only fully correct answers extend a streak; polls neither extend nor end one. */
export function streakMessage(fb: PlayerFeedback, outcome: AnswerOutcome): FeedbackMessage | null {
  if (outcome === 'poll') return null;
  if (outcome === 'correct') {
    if (fb.streak >= ON_FIRE_STREAK) return { kind: 'streak', text: `You're on fire! ${fb.streak}-answer streak!`, icon: 'flame', tone: 'flare' };
    if (fb.streak >= 2) return { kind: 'streak', text: `${fb.streak} correct answers in a row!`, icon: 'flame', tone: 'flare' };
    return null;
  }
  if (fb.streakLost >= 2) {
    const text =
      outcome === 'partial'
        ? `Your ${fb.streakLost}-answer streak ended — only fully correct answers keep it going.`
        : `Your ${fb.streakLost}-answer streak ended.${fb.questionsLeft > 0 ? ' Start a new one!' : ''}`;
    return { kind: 'streak_lost', text, icon: 'flame-out', tone: 'neutral' };
  }
  return null;
}

/** REVEAL lines under the outcome headline (outcome + points are the headline itself). */
export function revealFeedback(view: PlayerView): FeedbackMessage[] {
  const r = view.result;
  const fb = view.feedback;
  if (!r || !fb) return [];
  const streak = streakMessage(fb, outcomeOf(r, view.question?.scored !== false));
  return streak ? [streak] : [];
}

// ---------------------------------------------------------------------------
// Rank change, chase, lead (LEADERBOARD)
// ---------------------------------------------------------------------------

/** With 0 points everyone shares 1st (e.g. after a poll) — that is not a placing worth naming. */
function placed(view: PlayerView): boolean {
  return !!view.feedback && view.feedback.rank !== null && view.me.score > 0;
}

/** Players shown in the top 5 at `rank` (0 when that rank is not visible). */
function visibleAtRank(view: PlayerView, rank: number): number {
  return (view.leaderboardTop ?? []).filter((e) => e.rank === rank).length;
}

/** True when the player is known to share their rank. */
function tiedAtRank(view: PlayerView, fb: PlayerFeedback, rank: number): boolean {
  if (rank === 1 && fb.leadBy === null && fb.playerCount > 1) return true;
  return visibleAtRank(view, rank) > 1;
}

export function rankChangeMessage(view: PlayerView): FeedbackMessage | null {
  const fb = view.feedback;
  if (!fb || fb.rank === null || !placed(view)) return null;
  const d = fb.rankDelta;
  if (d === null) return { kind: 'rank', text: "You're on the board!", icon: 'sparkle', tone: 'flare' };
  if (d > 0) return { kind: 'rank', text: `You climbed ${pluralize(d, 'place')}!`, icon: 'up', tone: 'good' };
  if (d < 0) return { kind: 'rank', text: `You dropped ${pluralize(-d, 'place')}.`, icon: 'down', tone: 'bad' };
  const ord = formatOrdinal(fb.rank);
  const tied = fb.rank > 1 && tiedAtRank(view, fb, fb.rank);
  return { kind: 'rank', text: tied ? `Holding strong — tied for ${ord}!` : `Holding strong at ${ord} place!`, icon: 'hold', tone: 'neutral' };
}

/** Roughly what one question is worth (the current question's points; 1000 for polls). */
function questionWorth(view: PlayerView): number {
  const q = view.question;
  return q && q.scored && q.points > 0 ? q.points : DEFAULT_QUESTION_POINTS;
}

/** The gap to the next better rank. Names the player there unless that rank is known to be shared. */
export function chaseMessage(view: PlayerView): FeedbackMessage | null {
  const fb = view.feedback;
  const up = fb?.nextUp;
  if (!fb || !up || up.pointsBehind <= 0) return null;
  const ord = formatOrdinal(up.rank);
  const who = visibleAtRank(view, up.rank) > 1 ? `${ord} place` : `${up.nickname} in ${ord}`;
  const pts = pluralize(up.pointsBehind, 'point');
  if (fb.questionsLeft > 0 && up.pointsBehind <= questionWorth(view)) {
    return { kind: 'chase', text: `Only ${pts} behind ${who}!`, icon: 'target', tone: 'flare' };
  }
  return { kind: 'chase', text: `${pts} behind ${who}.`, icon: 'target', tone: 'neutral' };
}

export function leadMessage(view: PlayerView): FeedbackMessage | null {
  const fb = view.feedback;
  if (!fb || fb.rank !== 1 || !placed(view) || fb.playerCount < 2) return null;
  if (fb.leadBy !== null && fb.leadBy > 0) {
    return { kind: 'lead', text: `You're in the lead by ${pluralize(fb.leadBy, 'point')}!`, icon: 'crown', tone: 'good' };
  }
  return { kind: 'lead', text: "You're tied for the lead!", icon: 'crown', tone: 'flare' };
}

// ---------------------------------------------------------------------------
// Encouragement (LEADERBOARD)
// ---------------------------------------------------------------------------

export const ENCOURAGEMENTS = {
  comeback: ['Amazing comeback!', 'What a comeback — keep it rolling!'],
  final_first: ['Top of the board — what a performance!', "What a game — you're on top!"],
  final: ['What a game — well played!', 'Great effort right to the end!'],
  gaining: ["You're catching up!", "You're catching up — keep it going!"],
  leading: ["Stay sharp — everyone's chasing you!", "Keep it up — you're setting the pace!"],
  first_points: ['Your first points are just one answer away!', "Don't give up — the next question could change everything!"],
  dropped: ['Shake it off — the next question could change everything!', "Don't give up — the next question could change everything!"],
  close: ['So close — one great answer could do it!', "You're right on their heels — go get them!"],
  behind: ["Don't give up — the next question could change everything!", 'Every point counts — keep going!'],
  holding: ['Keep it up!', 'Nice and steady — keep it up!'],
} as const;

export type EncouragementBucket = keyof typeof ENCOURAGEMENTS;

/** Which kind of encouragement the player's real situation calls for (first match wins). */
export function encouragementBucket(view: PlayerView): EncouragementBucket | null {
  const fb = view.feedback;
  if (!fb) return null;
  const rank = fb.rank;
  const d = fb.rankDelta ?? 0;
  const half = Math.ceil(Math.max(fb.playerCount, 1) / 2);
  const scored = view.me.score > 0;

  // Climbed a lot, or from the bottom half into the top half.
  if (rank !== null && fb.previousRank !== null && d > 0 && (d >= 3 || (fb.previousRank > half && rank <= half))) return 'comeback';
  if (fb.questionsLeft <= 0) return rank === 1 && scored ? 'final_first' : 'final';
  if (d > 0) return 'gaining';
  if (rank === 1 && scored) return 'leading';
  if (!scored) return 'first_points';
  if (d < 0) return 'dropped';
  if (fb.nextUp && fb.nextUp.pointsBehind <= questionWorth(view)) return 'close';
  if (rank !== null && rank > 1) return 'behind';
  return 'holding';
}

export function encouragementMessage(view: PlayerView): FeedbackMessage | null {
  const bucket = encouragementBucket(view);
  if (!bucket) return null;
  const icon: FeedbackIcon = bucket === 'final_first' ? 'trophy' : 'sparkle';
  return { kind: 'encourage', text: pickVariant(ENCOURAGEMENTS[bucket], seedOf(view)), icon, tone: 'neutral' };
}

export interface LeaderboardFeedback {
  /** "You climbed 2 places!" / "You dropped 1 place." / "Holding strong at 2nd place!" */
  rank: FeedbackMessage | null;
  /** Lead ("You're in the lead by 230 points!") when 1st, otherwise the chase line. */
  standing: FeedbackMessage | null;
  encouragement: FeedbackMessage | null;
}

export function leaderboardFeedback(view: PlayerView): LeaderboardFeedback {
  if (!view.feedback) return { rank: null, standing: null, encouragement: null };
  return {
    rank: rankChangeMessage(view),
    standing: leadMessage(view) ?? chaseMessage(view),
    encouragement: encouragementMessage(view),
  };
}

// ---------------------------------------------------------------------------
// FINISHED (one extra line under the final placement)
// ---------------------------------------------------------------------------

const FINISHED_THANKS = ['Great effort — thanks for playing!', 'Well played — see you next game!'] as const;

export function finishedMessage(view: PlayerView): FeedbackMessage | null {
  const fb = view.feedback;
  if (!fb) return null;
  if (fb.bestStreak >= BADGE_STREAK) {
    return { kind: 'best_streak', text: `Best streak: ${fb.bestStreak} correct answers in a row!`, icon: 'flame', tone: 'flare' };
  }
  const rank = fb.rank ?? view.me.rank;
  if (view.me.score <= 0 || rank === null || rank === 1) return null; // "You won!" / "No points" already say it all
  if (rank <= 3) return { kind: 'final', text: 'A podium finish — brilliant!', icon: 'trophy', tone: 'good' };
  return { kind: 'final', text: pickVariant(FINISHED_THANKS, seedOf(view)), icon: 'sparkle', tone: 'neutral' };
}
