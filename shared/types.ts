import type { ThemeName, ThemePreference } from './theme.ts';
import type { ImageDisplay } from './imageDisplay.ts';
import type { CastMemberView } from './cast.ts';
export type { CastMemberView, CastMemberEditable, CastCrop, CastSlot, CastCostume } from './cast.ts';
export type { ImageDisplay, ImageFrame, ImageFit, StageImageFrame, PhoneImageFrame, StageImageSize, PhoneImageSize } from './imageDisplay.ts';
export type { ThemeName, ThemePreference } from './theme.ts';

/**
 * Shared domain + wire contract for Rally.
 * Imported by both server (Node type-stripping) and client (Vite).
 * Rules: erasable TypeScript only (no enums, no namespaces, no parameter properties).
 */

// ---------------------------------------------------------------------------
// Users & auth
// ---------------------------------------------------------------------------

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
}

// ---------------------------------------------------------------------------
// Roles & permissions
// ---------------------------------------------------------------------------

/** Role a signed-in user has on a quiz. 'owner' is implicit (quizzes.owner_id). */
export type QuizRole = 'owner' | 'host' | 'editor';
/** Roles that can be granted to collaborators through invites. */
export type CollaboratorRole = 'host' | 'editor';

export type QuizCapability =
  | 'view'            // read the draft
  | 'edit'            // change content, reorder, upload media
  | 'publish'         // create a published snapshot
  | 'launch'          // start a live session from a snapshot
  | 'manage_access'   // create/revoke invites, remove collaborators
  | 'delete'          // delete the quiz
  | 'duplicate';      // copy the quiz into a new quiz owned by the caller

// ---------------------------------------------------------------------------
// Quiz content (draft)
// ---------------------------------------------------------------------------

/**
 * Implemented question types. 'Image questions' are not a separate type: any
 * question can carry a prompt image and/or per-option images.
 * Future types (reserved, not implemented): 'ordering' | 'short_answer' | 'matching' | 'word_cloud'.
 */
export type QuestionType = 'single' | 'multi' | 'truefalse' | 'poll';

export interface QuestionOption {
  /** Client-generated UUID, unique within its question. */
  id: string;
  text: string;
  imageKey: string | null;
  imageAlt: string;
  isCorrect: boolean;
}

export interface Question {
  id: string;
  type: QuestionType;
  prompt: string;
  imageKey: string | null;
  imageAlt: string;
  durationSec: number;
  points: number;
  explanation: string;
  /** How the question image is framed on the big screen and on phones; null = original look. */
  imageDisplay: ImageDisplay | null;
  /** Monotonic per-question revision for optimistic concurrency. */
  revision: number;
  /** 0-based position within the quiz. */
  position: number;
  options: QuestionOption[];
  updatedAt: number;
  updatedBy: { userId: string; displayName: string } | null;
}

/** Body of PUT /api/quizzes/:id/questions/:qid */
export interface QuestionInput {
  type: QuestionType;
  prompt: string;
  imageKey: string | null;
  imageAlt: string;
  durationSec: number;
  points: number;
  explanation: string;
  options: QuestionOption[];
  /** Image framing; omitted = keep the stored value, null = reset to the original look. */
  imageDisplay?: ImageDisplay | null;
  /** The revision the client's edit was based on. Mismatch -> 409. */
  baseRevision: number;
}

export type QuizStatus = 'draft' | 'published';

export interface QuizSummary {
  id: string;
  title: string;
  description: string;
  role: QuizRole;
  status: QuizStatus;
  hasUnpublishedChanges: boolean;
  publishedVersion: number | null;
  questionCount: number;
  ownerName: string;
  updatedAt: number;
  createdAt: number;
}

export interface QuizDraft {
  id: string;
  title: string;
  description: string;
  metaRevision: number;
  structureRevision: number;
  status: QuizStatus;
  publishedVersion: number | null;
  hasUnpublishedChanges: boolean;
  role: QuizRole;
  ownerId: string;
  ownerName: string;
  questions: Question[];
  updatedAt: number;
}

/** Body of PATCH /api/quizzes/:id */
export interface QuizMetaInput {
  title: string;
  description: string;
  baseRevision: number;
}

export interface QuizMeta {
  id: string;
  title: string;
  description: string;
  metaRevision: number;
  hasUnpublishedChanges: boolean;
  updatedAt: number;
}

export interface MediaUploadResult {
  key: string;
  url: string;
  mime: string;
  sizeBytes: number;
  width: number;
  height: number;
}

// ---------------------------------------------------------------------------
// Collaboration & invites
// ---------------------------------------------------------------------------

export interface Collaborator {
  userId: string;
  displayName: string;
  /** Only included for the owner. */
  email?: string;
  role: QuizRole;
  addedAt: number;
}

export interface InviteInfo {
  id: string;
  role: CollaboratorRole;
  label: string;
  createdAt: number;
  expiresAt: number | null;
  maxUses: number | null;
  useCount: number;
  revokedAt: number | null;
  /** Derived: not revoked, not expired, uses remaining. */
  active: boolean;
}

/** Response of POST /api/quizzes/:id/invites — the token is only ever returned here. */
export interface InviteCreated {
  invite: InviteInfo;
  token: string;
  /** Absolute URL to /invite/:token */
  url: string;
}

/** Response of GET /api/invites/:token (requires login). */
export interface InvitePreview {
  valid: boolean;
  /** 'removed' = this link predates the caller's removal from the quiz (it still works for others). */
  reason?: 'not_found' | 'revoked' | 'expired' | 'exhausted' | 'removed';
  quizId?: string;
  quizTitle?: string;
  role?: CollaboratorRole;
  invitedBy?: string;
  /** The caller's current role on the quiz (null/absent = not a member). */
  currentRole?: QuizRole | null;
  /**
   * True only when redeeming would change nothing: the caller is the owner, or already
   * holds a role at least as strong as the invite's (host > editor). An editor opening a
   * host invite gets false, so the UI offers the upgrade.
   */
  alreadyMember?: boolean;
}

/** GET /api/config — public, non-secret server settings the client needs. */
export interface PublicConfig {
  maxUploadBytes: number;
  /** True when the server was started with SIGNUP_CODE: new accounts must provide it. */
  signupCodeRequired: boolean;
  /** Site default for viewers without a saved preference (env DEFAULT_THEME; 'auto' = by season). */
  defaultTheme: ThemePreference;
}

/** Presence entry in the collaborative editor. */
export interface EditorPresence {
  userId: string;
  displayName: string;
  /** Question currently focused, if any. */
  questionId: string | null;
}

// ---------------------------------------------------------------------------
// Published snapshot (immutable content used by live sessions)
// ---------------------------------------------------------------------------

export interface SnapshotOption {
  id: string;
  text: string;
  imageKey: string | null;
  imageAlt: string;
  isCorrect: boolean;
}

export interface SnapshotQuestion {
  id: string;
  type: QuestionType;
  prompt: string;
  imageKey: string | null;
  imageAlt: string;
  durationSec: number;
  points: number;
  explanation: string;
  options: SnapshotOption[];
  /** Absent in snapshots published before image settings existed (= original look). */
  imageDisplay?: ImageDisplay | null;
}

export interface QuizSnapshot {
  quizId: string;
  version: number;
  title: string;
  description: string;
  publishedAt: number;
  questions: SnapshotQuestion[];
}

/** Publish-time validation problem. questionId null = quiz-level issue. */
export interface ValidationIssue {
  questionId: string | null;
  field: string;
  message: string;
}

// ---------------------------------------------------------------------------
// Live sessions
// ---------------------------------------------------------------------------

export type GamePhase =
  | 'LOBBY'
  | 'COUNTDOWN'
  | 'QUESTION_OPEN'
  | 'ANSWER_LOCKED'
  | 'REVEAL'
  | 'LEADERBOARD'
  | 'PAUSED'
  | 'FINISHED'
  | 'CANCELLED';

export type SessionStatus = 'active' | 'finished' | 'cancelled' | 'expired';

/** Response of POST /api/quizzes/:id/sessions */
export interface SessionCreated {
  /** Theme stored with the session (everyone in this game sees it). */
  theme: ThemeName;
  sessionId: string;
  pin: string;
  hostUrl: string;
  joinUrl: string;
  displayUrl: string;
}

/** Response of GET /api/join/:pin */
export interface JoinLookup {
  /** The game's theme, so the join page can switch look before the player joins. */
  theme: ThemeName;
  /** The host's Christmas cast (always both slots; headUrl null = cartoon face). Shown in the Christmas theme. */
  cast: CastMemberView[];
  sessionId: string;
  quizTitle: string;
  phase: GamePhase;
  joinable: boolean;
  reason?: 'locked' | 'ended';
}

/** A question as shown to players/projector. NEVER contains correctness. */
export interface PublicQuestion {
  id: string;
  index: number;
  total: number;
  type: QuestionType;
  prompt: string;
  imageUrl: string | null;
  imageAlt: string;
  durationSec: number;
  points: number;
  scored: boolean;
  options: PublicOption[];
  /** Image framing for stage + phone (null = original look). Sent from COUNTDOWN on (no options then). */
  imageDisplay: ImageDisplay | null;
}

export interface PublicOption {
  id: string;
  text: string;
  imageUrl: string | null;
  imageAlt: string;
}

export interface RevealInfo {
  correctOptionIds: string[];
  explanation: string;
  /** optionId -> number of players who selected it */
  counts: Record<string, number>;
  answeredCount: number;
  correctCount: number;
  /** Players who earned partial credit (multi-select only). */
  partialCount: number;
}

export interface LeaderboardEntry {
  playerId: string;
  nickname: string;
  score: number;
  /** Competition rank: ties share a rank ("1, 1, 3"). */
  rank: number;
  /** Rank before the most recent question; null if the player had no rank yet. */
  previousRank: number | null;
  /** Points earned on the most recent question. */
  lastPoints: number;
  /** Consecutive FULLY correct answers up to the latest question (polls neither extend nor break it). */
  streak: number;
}

export interface RosterPlayer {
  playerId: string;
  nickname: string;
  connected: boolean;
  score: number;
  answered: boolean;
}

/** Fields shared by host and display views. */
export interface StageView {
  /** The game's theme (chosen by the host at launch). */
  theme: ThemeName;
  /** The host's Christmas cast for the lobby animation (both slots; live-updated when the host edits it). */
  cast: CastMemberView[];
  sessionId: string;
  pin: string;
  joinUrl: string;
  quizTitle: string;
  phase: GamePhase;
  /** Phase that was active when PAUSED was entered. */
  pausedFrom: GamePhase | null;
  /** 0-based index of the current question; -1 in LOBBY. */
  questionIndex: number;
  totalQuestions: number;
  question: PublicQuestion | null;
  /** Epoch ms (server clock) when COUNTDOWN ends. */
  countdownEndsAt: number | null;
  /** Epoch ms (server clock) when the current question closes. */
  deadline: number | null;
  /** Remaining ms frozen while PAUSED. */
  pausedRemainingMs: number | null;
  answeredCount: number;
  playerCount: number;
  /** Only populated in REVEAL / LEADERBOARD / FINISHED. */
  reveal: RevealInfo | null;
  /** Top 10 for the stage. Populated in LEADERBOARD and FINISHED. */
  leaderboard: LeaderboardEntry[] | null;
  /**
   * FINISHED only: every player in ranks 1–3 who scored more than 0 points (ties included).
   * An empty array means nobody scored (e.g. a poll-only quiz) — show "no winners", not a podium.
   */
  podium: LeaderboardEntry[] | null;
  joinLocked: boolean;
}

export interface HostView extends StageView {
  role: 'host';
  roster: RosterPlayer[];
  /** Full standings (all players), populated in LEADERBOARD and FINISHED. */
  standings: LeaderboardEntry[] | null;
}

export interface DisplayView extends StageView {
  role: 'display';
}

export interface PlayerAnswerState {
  optionIds: string[];
  /** ms after question open */
  responseMs: number;
}

/** How a player's answer to one question was judged. */
export type AnswerOutcome = 'correct' | 'partial' | 'incorrect' | 'no_answer' | 'poll';

export interface PlayerResult {
  /** null for unscored polls; true only when FULLY correct (partial credit is false here). */
  correct: boolean | null;
  outcome: AnswerOutcome;
  /** Credit for the selection, 0–1 (1 = fully correct; multi-select partial credit in between). */
  accuracy: number;
  /** Multi-select detail (single / true-false: 0 or 1 of 1). */
  correctSelected: number;
  correctTotal: number;
  wrongSelected: number;
  answered: boolean;
  pointsAwarded: number;
  correctOptionIds: string[];
  explanation: string;
}

export interface PlayerView {
  role: 'player';
  /** The game's theme (chosen by the host at launch). */
  theme: ThemeName;
  sessionId: string;
  quizTitle: string;
  phase: GamePhase;
  pausedFrom: GamePhase | null;
  questionIndex: number;
  totalQuestions: number;
  question: PublicQuestion | null;
  countdownEndsAt: number | null;
  deadline: number | null;
  pausedRemainingMs: number | null;
  playerCount: number;
  me: {
    playerId: string;
    nickname: string;
    score: number;
    rank: number | null;
    previousRank: number | null;
  };
  /** The player's accepted answer to the current question, if any. */
  myAnswer: PlayerAnswerState | null;
  /** Populated in REVEAL / LEADERBOARD / FINISHED for the current question. */
  result: PlayerResult | null;
  /** Top 5 in LEADERBOARD / FINISHED. */
  leaderboardTop: LeaderboardEntry[] | null;
  /** Personal performance data, populated in REVEAL / LEADERBOARD / FINISHED (null otherwise). */
  feedback: PlayerFeedback | null;
}

/** Facts the phone turns into streak / rank / encouragement messages (enhancement 5). */
export interface PlayerFeedback {
  /** Consecutive fully correct answers, including the latest question. */
  streak: number;
  /** Longest streak so far in this game. */
  bestStreak: number;
  /** The latest question ended a streak of 2 or more. */
  streakLost: number;
  /** Rank after / before the latest question (competition ranking; null before any rank). */
  rank: number | null;
  previousRank: number | null;
  /** previousRank - rank: positive = climbed, negative = dropped, 0 = held, null = no previous rank. */
  rankDelta: number | null;
  /** The next better rank to chase (null when first). pointsBehind > 0. */
  nextUp: { rank: number; nickname: string; pointsBehind: number } | null;
  /** When first: lead over the next rank (null when tied for first or alone). */
  leadBy: number | null;
  playerCount: number;
  /** Questions still to come after the latest one. */
  questionsLeft: number;
}

export type GameView = HostView | DisplayView | PlayerView;

/** Named protocol events (masterplan §9). Carried in SessionStateMessage.event. */
export type GameEventName =
  | 'session_reconnected'
  | 'player_joined'
  | 'roster_updated'
  | 'countdown_started'
  | 'question_opened'
  | 'answer_submitted'
  | 'question_closed'
  | 'answer_revealed'
  | 'leaderboard_updated'
  | 'game_paused'
  | 'game_resumed'
  | 'game_finished'
  | 'game_cancelled';

/** Server -> client 'session_state' payload: always a full role-specific snapshot. */
export interface SessionStateMessage<V extends GameView = GameView> {
  event: GameEventName;
  view: V;
  /** Server epoch ms at send time, for client clock-offset estimation. */
  serverNow: number;
}

// ---------------------------------------------------------------------------
// Socket.IO payloads ('/game' namespace)
// ---------------------------------------------------------------------------

export interface PlayerJoinRequest {
  pin: string;
  nickname: string;
  /**
   * Client UUID generated once per nickname attempt. Re-sending the same joinId + nickname
   * (e.g. after a lost ack) returns the same player instead of failing with nickname_taken.
   */
  joinId?: string;
}

export interface PlayerJoinOk {
  ok: true;
  sessionId: string;
  playerId: string;
  /** Secret used to resume after disconnect; store client-side only. */
  reconnectToken: string;
}

export interface PlayerResumeRequest {
  sessionId: string;
  playerId: string;
  reconnectToken: string;
}

export interface AnswerSubmitRequest {
  sessionId: string;
  questionIndex: number;
  optionIds: string[];
  /** Client-generated UUID: identical retries are idempotent. */
  submissionId: string;
}

export interface AnswerAck {
  ok: true;
  questionIndex: number;
  optionIds: string[];
  responseMs: number;
  duplicate: boolean;
}

export type SocketErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'invalid'
  | 'wrong_phase'
  | 'too_late'
  | 'already_answered'
  | 'nickname_taken'
  | 'join_locked'
  | 'session_ended'
  | 'rate_limited'
  | 'kicked'
  | 'internal';

export interface SocketError {
  ok: false;
  code: SocketErrorCode;
  message: string;
}

export type SocketAck<T> = T | SocketError;

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export interface QuestionStats {
  index: number;
  questionId: string;
  prompt: string;
  type: QuestionType;
  answeredCount: number;
  correctCount: number;
  /** Answers that earned partial credit (multi-select). */
  partialCount: number;
  averageResponseMs: number | null;
  counts: Record<string, number>;
  options: { id: string; text: string; isCorrect: boolean }[];
}

export interface SessionResults {
  sessionId: string;
  quizTitle: string;
  status: SessionStatus;
  phase: GamePhase;
  createdAt: number;
  endedAt: number | null;
  playerCount: number;
  standings: LeaderboardEntry[];
  questions: QuestionStats[];
}

export interface SessionListItem {
  theme: ThemeName;
  sessionId: string;
  quizId: string;
  quizTitle: string;
  pin: string;
  status: SessionStatus;
  phase: GamePhase;
  playerCount: number;
  createdAt: number;
  endedAt: number | null;
}

// ---------------------------------------------------------------------------
// Errors (HTTP)
// ---------------------------------------------------------------------------

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    /** Validation details, conflict payloads, etc. */
    details?: unknown;
  };
}

/** 409 body details for question conflicts. */
export interface QuestionConflictDetails {
  current: Question;
}

/** 409 body details for quiz meta conflicts. */
export interface MetaConflictDetails {
  current: QuizMeta;
}

/** 409 body details for reorder conflicts (question set changed). */
export interface OrderConflictDetails {
  questionIds: string[];
  structureRevision: number;
}
