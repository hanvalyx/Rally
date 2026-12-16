/**
 * QuizSyncEngine — collaborative editing client for one quiz (docs/ARCHITECTURE.md §7).
 *
 * Mutations go over HTTP; the '/editor' socket is only for fan-out and presence.
 * Framework-free on purpose: the engine owns timers, in-flight requests and revision
 * bookkeeping, and publishes an immutable SyncSnapshot that React reads through
 * useSyncExternalStore (see useQuizSync.ts).
 *
 * Guarantees
 *  - Edits are never silently lost: each question keeps { server, local, dirty }; local
 *    edits autosave (debounced) with PUT + baseRevision = server.revision.
 *  - Edits never silently overwrite someone else's: a stale baseRevision gets a 409 and
 *    the user chooses Keep mine (re-PUT on the new revision) or Use theirs.
 *  - Remote upserts with revision <= the one held are ignored; remote upserts that arrive
 *    while the question has unsaved edits only flag "Changed by X" (the save then 409s).
 *  - Title / description conflicts merge field by field: a field only one side changed keeps
 *    that side's value; a field both changed adopts theirs with a "Use mine instead" notice
 *    (or, if the user kept typing in that same field while the save was in flight, keeps what
 *    they typed with a "Use theirs instead" notice — the input is never yanked mid-typing).
 *  - Network failures retry with exponential backoff ("Offline — retrying").
 *  - Structure changes (add / delete / duplicate / reorder) apply from responses and
 *    broadcasts; gaps in structureRevision or reorder conflicts trigger a resync (GET).
 *  - Image uploads in progress count as unsaved work; one that finishes after stop() is still
 *    saved, and notice actions ("Restore my version", "Use mine instead") still work after stop().
 */
import type { Socket } from 'socket.io-client';
import { ApiError, apiDelete, apiGet, apiPatch, apiPost, apiPut, errorMessage } from '../../lib/api.ts';
import { connectNamespace, emitWithAck } from '../../lib/socket.ts';
import type {
  EditorPresence,
  MetaConflictDetails,
  Question,
  QuestionConflictDetails,
  QuestionInput,
  QuestionType,
  QuizDraft,
  QuizMeta,
  QuizRole,
  QuizStatus,
  SocketError,
  ValidationIssue,
} from '../../../../shared/types.ts';
import { AUTOSAVE_DELAY_MS, contentOf, extractIssues, newClientId, quizApi, sameImageDisplay, type QuestionContent } from './editorModel.ts';

/**
 * Server → client editor events. Mirrors EDITOR_EVENTS in server/realtime/io.ts, which can't be
 * imported here because that module pulls in the Socket.IO server.
 */
export const EDITOR_EVENTS = {
  metaUpdated: 'quiz:meta_updated',
  questionUpserted: 'quiz:question_upserted',
  questionDeleted: 'quiz:question_deleted',
  orderUpdated: 'quiz:order_updated',
  published: 'quiz:published',
  presence: 'editor:presence',
  accessRevoked: 'editor:access_revoked',
} as const;

const FLASH_MS = 4000;
const MAX_BACKOFF_MS = 30_000;
/** How long flushAll() waits for image uploads in progress before reporting them as pending. */
const UPLOAD_WAIT_MS = 15_000;

type Timer = ReturnType<typeof setTimeout>;
type MetaField = 'title' | 'description';
type MetaPatch = { title?: string; description?: string };
const META_FIELDS: readonly MetaField[] = ['title', 'description'];

// ---------------------------------------------------------------------------
// Public snapshot types
// ---------------------------------------------------------------------------

export type SaveStatus = 'saved' | 'saving' | 'offline' | 'conflict' | 'error';
export type SocketState = 'connecting' | 'online' | 'reconnecting';

export interface QuestionView {
  id: string;
  /** Latest version acknowledged by / adopted from the server. */
  server: Question;
  /** What the user sees and edits. */
  local: QuestionContent;
  /** Local edits not yet acknowledged by the server. */
  dirty: boolean;
  saving: boolean;
  /** A save failed for network reasons and is waiting to retry. */
  retrying: boolean;
  /** Non-retryable save error (e.g. validation) — shown with a retry. */
  error: string | null;
  /** Server version that conflicts with local edits (409), awaiting a decision. */
  conflict: Question | null;
  /** Someone changed this question while it had unsaved local edits. */
  remoteChangeBy: string | null;
  /** Brief "Updated by X" highlight after a remote change was applied. */
  updatedBy: string | null;
}

export interface MetaView {
  title: string;
  description: string;
  serverTitle: string;
  serverDescription: string;
  metaRevision: number;
  dirty: boolean;
  saving: boolean;
  retrying: boolean;
  error: string | null;
}

export interface QuizInfo {
  id: string;
  role: QuizRole;
  ownerId: string;
  ownerName: string;
  status: QuizStatus;
  publishedVersion: number | null;
  hasUnpublishedChanges: boolean;
}

export interface SyncSnapshot {
  phase: 'loading' | 'ready' | 'error';
  loadError: { message: string; notFound: boolean } | null;
  quiz: QuizInfo | null;
  meta: MetaView | null;
  order: readonly string[];
  questions: Readonly<Record<string, QuestionView>>;
  presence: readonly EditorPresence[];
  socket: SocketState;
  accessRevoked: boolean;
  saveStatus: SaveStatus;
  /** Ids (in list order) of questions waiting for a conflict decision. */
  conflictIds: readonly string[];
}

export interface SyncNotice {
  tone: 'info' | 'success' | 'warning' | 'error';
  title?: string;
  message: string;
  action?: { label: string; onClick: () => void };
  /** Keep on screen until dismissed. */
  sticky?: boolean;
}

export interface UnsavedSummary {
  ok: boolean;
  conflicts: number;
  offline: number;
  errors: number;
  pending: number;
  /** Image uploads still in progress. */
  uploading: number;
}

export type PublishOutcome =
  | { kind: 'published'; version: number; publishedAt: number }
  | { kind: 'invalid'; issues: ValidationIssue[]; message: string }
  | { kind: 'unsaved'; summary: UnsavedSummary; message: string }
  | { kind: 'error'; message: string };

// ---------------------------------------------------------------------------
// Internal state
// ---------------------------------------------------------------------------

interface QState {
  view: QuestionView;
  editSeq: number;
  savedSeq: number;
  inFlight: Promise<void> | null;
  timer: Timer | null;
  retryTimer: Timer | null;
  flashTimer: Timer | null;
  attempt: number;
  /** Highest remote version received while a save was in flight (resolved afterwards). */
  pendingRemote: Question | null;
}

interface MetaState {
  view: MetaView;
  editSeq: number;
  savedSeq: number;
  inFlight: Promise<void> | null;
  timer: Timer | null;
  retryTimer: Timer | null;
  attempt: number;
  pendingRemote: QuizMeta | null;
  /** editSeq of the last local change to each field (so a 409 can tell which field was typed in mid-save). */
  fieldSeq: Record<MetaField, number>;
}

type JoinAck = { ok: true; presence: EditorPresence[] } | SocketError;

function isRetryable(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  return err.status === 0 || err.status === 408 || err.status === 429 || err.status >= 500;
}

function backoffMs(attempt: number): number {
  const base = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.max(0, attempt - 1));
  return Math.round(base * (0.8 + Math.random() * 0.4));
}

function sameText(a: string, b: string): boolean {
  return a.trim().replace(/\s+/g, ' ') === b.trim().replace(/\s+/g, ' ');
}

function clip(text: string, max = 60): string {
  const t = text.trim().replace(/\s+/g, ' ');
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** e.g. `Your title: “Quiz night”` — quotes only the fields in the patch. */
function describeMeta(patch: MetaPatch, whose: 'Your' | 'Their'): string {
  const parts: string[] = [];
  if (patch.title !== undefined) parts.push(`${whose} title: “${clip(patch.title) || 'Untitled'}”`);
  if (patch.description !== undefined) parts.push(`${whose} description: ${patch.description.trim() ? `“${clip(patch.description)}”` : '(empty)'}`);
  return parts.join('. ');
}

function pickMeta(values: Record<MetaField, string>, fields: readonly MetaField[]): MetaPatch {
  const patch: MetaPatch = {};
  for (const f of fields) patch[f] = values[f];
  return patch;
}

/** "the title", "the description" or "the title and description". */
function fieldsLabel(fields: readonly MetaField[]): string {
  return fields.length === 2 ? 'the title and description' : `the ${fields[0]}`;
}

/** True when two versions are equivalent (ignoring whitespace the server normalises). */
export function sameContent(a: QuestionContent, b: QuestionContent): boolean {
  if (a.type !== b.type || a.imageKey !== b.imageKey || a.durationSec !== b.durationSec || a.points !== b.points) return false;
  if (!sameText(a.prompt, b.prompt) || !sameText(a.imageAlt, b.imageAlt) || !sameText(a.explanation, b.explanation)) return false;
  // Image framing (null = original look). Without a picture the server stores no framing at all.
  if (a.imageKey && !sameImageDisplay(a.imageDisplay, b.imageDisplay)) return false;
  if (a.options.length !== b.options.length) return false;
  return a.options.every((o, i) => {
    const p = b.options[i];
    return o.id === p.id && o.isCorrect === p.isCorrect && o.imageKey === p.imageKey && sameText(o.text, p.text) && sameText(o.imageAlt, p.imageAlt);
  });
}

function newQState(q: Question): QState {
  return {
    view: {
      id: q.id,
      server: q,
      local: contentOf(q),
      dirty: false,
      saving: false,
      retrying: false,
      error: null,
      conflict: null,
      remoteChangeBy: null,
      updatedBy: null,
    },
    editSeq: 0,
    savedSeq: 0,
    inFlight: null,
    timer: null,
    retryTimer: null,
    flashTimer: null,
    attempt: 0,
    pendingRemote: null,
  };
}

function clearTimer(t: Timer | null): null {
  if (t !== null) clearTimeout(t);
  return null;
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

export class QuizSyncEngine {
  readonly quizId: string;
  readonly userId: string;
  private readonly notify: (notice: SyncNotice) => void;

  private listeners = new Set<() => void>();
  private snap: SyncSnapshot;

  private phase: SyncSnapshot['phase'] = 'loading';
  private loadError: SyncSnapshot['loadError'] = null;
  private quizInfo: QuizInfo | null = null;
  private meta: MetaState | null = null;
  private qs = new Map<string, QState>();
  private order: string[] = [];
  private presence: EditorPresence[] = [];
  private socketState: SocketState = 'connecting';
  private accessRevoked = false;

  private socket: Socket | null = null;
  private stopped = false;
  private loaded = false;
  private joinedOnce = false;
  private resyncAfterLoad = false;
  private joinRetryTimer: Timer | null = null;
  private structureRevision = 0;
  private resyncTimer: Timer | null = null;
  private resyncing: Promise<void> | null = null;
  private resyncAgain = false;
  private orderBusy = false;
  private pendingOrder: string[] | null = null;
  /** Highest structureRevision of a co-editor reorder that arrived while our own reorder was in flight. */
  private remoteOrderRevWhileBusy = 0;
  /** Bumped by every change that makes the draft differ from the published version. */
  private changeSeq = 0;
  /** Image uploads in progress: each ends with a question edit (see beginUpload). */
  private uploads = 0;
  /** Saves fired by stop(); late detached saves wait for them so they build on the latest revision. */
  private exitFlush: Promise<unknown> = Promise.resolve();
  private focusId: string | null = null;
  /** Tombstones: deleted question ids never come back (restores get new ids). */
  private deleted = new Set<string>();
  /** Questions this tab is deleting right now (suppresses "deleted by someone else"). */
  private deleting = new Set<string>();

  constructor(quizId: string, userId: string, notify: (notice: SyncNotice) => void) {
    this.quizId = quizId;
    this.userId = userId;
    this.notify = notify;
    this.snap = this.buildSnapshot();
  }

  // -------------------------------------------------------------------------
  // Store plumbing (useSyncExternalStore)
  // -------------------------------------------------------------------------

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): SyncSnapshot => this.snap;

  private buildSnapshot(): SyncSnapshot {
    const questions: Record<string, QuestionView> = {};
    for (const [id, s] of this.qs) questions[id] = s.view;
    return {
      phase: this.phase,
      loadError: this.loadError,
      quiz: this.quizInfo,
      meta: this.meta?.view ?? null,
      order: this.order,
      questions,
      presence: this.presence,
      socket: this.socketState,
      accessRevoked: this.accessRevoked,
      saveStatus: this.deriveSaveStatus(),
      conflictIds: this.order.filter((id) => this.qs.get(id)?.view.conflict),
    };
  }

  private emit(): void {
    if (this.stopped) return;
    this.snap = this.buildSnapshot();
    for (const l of this.listeners) l();
  }

  private deriveSaveStatus(): SaveStatus {
    const views = [...this.qs.values()].map((s) => s.view);
    const m = this.meta?.view;
    if (views.some((v) => v.conflict)) return 'conflict';
    if (views.some((v) => v.error) || m?.error) return 'error';
    if (views.some((v) => v.retrying) || m?.retrying) return 'offline';
    if (views.some((v) => v.dirty || v.saving) || m?.dirty || m?.saving || this.orderBusy || this.pendingOrder || this.uploads > 0) return 'saving';
    return 'saved';
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  start(): void {
    void this.load();
    this.connect();
  }

  /** Re-run the initial load (after a load error). */
  reload(): void {
    if (this.loaded) return;
    void this.load();
  }

  stop(): void {
    if (this.stopped) return;
    // Last-chance flush: fire pending saves without waiting (the SPA keeps running after unmount).
    this.flushOnExit();
    this.stopped = true;
    for (const s of this.qs.values()) this.clearQTimers(s);
    if (this.meta) {
      this.meta.timer = clearTimer(this.meta.timer);
      this.meta.retryTimer = clearTimer(this.meta.retryTimer);
    }
    this.resyncTimer = clearTimer(this.resyncTimer);
    this.joinRetryTimer = clearTimer(this.joinRetryTimer);
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.disconnect();
      this.socket = null;
    }
    this.listeners.clear();
  }

  private async load(): Promise<void> {
    this.phase = 'loading';
    this.loadError = null;
    this.emit();
    try {
      const { quiz } = await apiGet<{ quiz: QuizDraft }>(quizApi(this.quizId));
      if (this.stopped) return;
      this.init(quiz);
      this.loaded = true;
      this.phase = 'ready';
      this.emit();
      if (this.resyncAfterLoad) {
        this.resyncAfterLoad = false;
        this.scheduleResync(0);
      }
    } catch (err) {
      if (this.stopped) return;
      this.phase = 'error';
      this.loadError = { message: errorMessage(err), notFound: err instanceof ApiError && (err.status === 404 || err.status === 403) };
      this.emit();
    }
  }

  private init(d: QuizDraft): void {
    this.quizInfo = {
      id: d.id,
      role: d.role,
      ownerId: d.ownerId,
      ownerName: d.ownerName,
      status: d.status,
      publishedVersion: d.publishedVersion,
      hasUnpublishedChanges: d.hasUnpublishedChanges,
    };
    this.structureRevision = d.structureRevision;
    this.meta = {
      view: {
        title: d.title,
        description: d.description,
        serverTitle: d.title,
        serverDescription: d.description,
        metaRevision: d.metaRevision,
        dirty: false,
        saving: false,
        retrying: false,
        error: null,
      },
      editSeq: 0,
      savedSeq: 0,
      inFlight: null,
      timer: null,
      retryTimer: null,
      attempt: 0,
      pendingRemote: null,
      fieldSeq: { title: 0, description: 0 },
    };
    this.qs.clear();
    for (const q of d.questions) this.qs.set(q.id, newQState(q));
    this.order = d.questions.map((q) => q.id);
  }

  // -------------------------------------------------------------------------
  // Socket
  // -------------------------------------------------------------------------

  private connect(): void {
    const socket = connectNamespace('/editor');
    this.socket = socket;
    socket.on('connect', () => {
      if (this.stopped) return;
      this.socketState = 'online';
      this.emit();
      void this.join();
    });
    socket.on('disconnect', () => {
      if (this.stopped) return;
      this.socketState = 'reconnecting';
      this.presence = [];
      this.emit();
    });
    socket.on('connect_error', () => {
      if (this.stopped) return;
      // Once the draft is on screen, tell the user live updates are paused even if the socket never connected.
      this.socketState = this.joinedOnce || this.loaded ? 'reconnecting' : 'connecting';
      this.emit();
    });
    socket.on(EDITOR_EVENTS.metaUpdated, (m: QuizMeta) => {
      if (!this.ready()) return;
      this.applyRemoteMeta(m);
      this.emit();
    });
    socket.on(EDITOR_EVENTS.questionUpserted, (p: { question: Question; structureRevision: number }) => this.onRemoteUpsert(p.question, p.structureRevision));
    socket.on(EDITOR_EVENTS.questionDeleted, (p: { questionId: string; structureRevision: number }) => this.onRemoteDelete(p.questionId, p.structureRevision));
    socket.on(EDITOR_EVENTS.orderUpdated, (p: { questionIds: string[]; structureRevision: number }) => this.onRemoteOrder(p.questionIds, p.structureRevision));
    socket.on(EDITOR_EVENTS.published, (p: { version: number; publishedAt: number }) => {
      if (!this.ready()) return;
      this.applyPublished(p.version);
      this.emit();
    });
    socket.on(EDITOR_EVENTS.presence, (list: EditorPresence[]) => {
      if (this.stopped || !Array.isArray(list)) return;
      this.presence = list;
      this.emit();
    });
    socket.on(EDITOR_EVENTS.accessRevoked, (p: { quizId?: string }) => {
      if (p?.quizId === this.quizId) this.revoke();
    });
  }

  private async join(): Promise<void> {
    const socket = this.socket;
    if (!socket || this.stopped) return;
    this.joinRetryTimer = clearTimer(this.joinRetryTimer);
    try {
      const ack = await emitWithAck<JoinAck>(socket, 'editor:join', { quizId: this.quizId });
      if (this.stopped || socket !== this.socket) return;
      if (ack && ack.ok) {
        this.presence = Array.isArray(ack.presence) ? ack.presence : [];
        if (this.focusId) socket.emit('editor:focus', { quizId: this.quizId, questionId: this.focusId });
        // Events may have been missed before (re)joining the room: catch up with a fresh GET.
        if (this.loaded) this.scheduleResync(0);
        else this.resyncAfterLoad = true;
        this.joinedOnce = true;
        this.retryAllNow();
        this.emit();
      } else if (ack && (ack.code === 'not_found' || ack.code === 'forbidden')) {
        if (this.loaded) this.revoke();
      } else if (ack && ack.code === 'unauthorized') {
        this.notify({ tone: 'error', title: 'You’re signed out', message: 'Sign in again to keep editing. Unsaved changes stay on this page.', sticky: true });
      } else {
        this.retryJoinLater();
      }
    } catch {
      this.retryJoinLater();
    }
  }

  private retryJoinLater(): void {
    if (this.stopped || !this.socket?.connected) return;
    this.joinRetryTimer = clearTimer(this.joinRetryTimer);
    this.joinRetryTimer = setTimeout(() => void this.join(), 3000);
  }

  /** Tell co-editors which question this tab is looking at. */
  focus(questionId: string | null): void {
    if (this.focusId === questionId) return;
    this.focusId = questionId;
    if (this.socket?.connected && this.joinedOnce && !this.accessRevoked) {
      this.socket.emit('editor:focus', { quizId: this.quizId, questionId });
    }
  }

  private revoke(): void {
    if (this.accessRevoked || this.stopped) return;
    this.accessRevoked = true;
    for (const s of this.qs.values()) this.clearQTimers(s);
    if (this.meta) {
      this.meta.timer = clearTimer(this.meta.timer);
      this.meta.retryTimer = clearTimer(this.meta.retryTimer);
    }
    this.resyncTimer = clearTimer(this.resyncTimer);
    this.socket?.disconnect();
    this.emit();
  }

  private ready(): boolean {
    return this.loaded && !this.stopped && !this.accessRevoked;
  }

  private canSave(): boolean {
    return this.ready();
  }

  // -------------------------------------------------------------------------
  // Remote events
  // -------------------------------------------------------------------------

  private onRemoteUpsert(q: Question, structureRevision: number): void {
    if (!this.ready() || !q || typeof q.id !== 'string') return;
    const s = this.qs.get(q.id);
    if (!s) {
      if (this.deleted.has(q.id) || this.deleting.has(q.id)) return;
      this.insertQuestion(q, true);
      this.noteStructure(structureRevision, true);
    } else {
      this.noteStructure(structureRevision, false);
      this.applyRemoteQuestion(s, q);
    }
    this.markUnpublished();
    this.emit();
  }

  private onRemoteDelete(questionId: string, structureRevision: number): void {
    if (!this.ready()) return;
    this.deleted.add(questionId);
    this.noteStructure(structureRevision, true);
    const s = this.qs.get(questionId);
    if (s) this.removeQuestion(s, !this.deleting.has(questionId));
    this.markUnpublished();
    this.emit();
  }

  private onRemoteOrder(ids: string[], structureRevision: number): void {
    if (!this.ready() || !Array.isArray(ids)) return;
    if (this.orderBusy) {
      // Our own reorder is in flight and its response sets the order. Remember this one: if it
      // committed after ours (higher revision), pumpOrder resyncs to adopt it.
      if (typeof structureRevision === 'number') this.remoteOrderRevWhileBusy = Math.max(this.remoteOrderRevWhileBusy, structureRevision);
      this.markUnpublished();
      return;
    }
    if (structureRevision <= this.structureRevision) return;
    const gap = structureRevision > this.structureRevision + 1;
    this.structureRevision = structureRevision;
    const known = new Set(this.order);
    const sameSet = ids.length === this.order.length && ids.every((id) => known.has(id));
    if (gap || !sameSet) this.scheduleResync(0);
    if (sameSet) {
      this.order = [...ids];
      this.markUnpublished();
      this.emit();
    }
  }

  /** `keepUnpublished`: a change was seen after the publish was requested, so it may not be in it. */
  private applyPublished(version: number, keepUnpublished = false): void {
    if (!this.quizInfo) return;
    this.quizInfo = {
      ...this.quizInfo,
      status: 'published',
      publishedVersion: Math.max(version, this.quizInfo.publishedVersion ?? 0),
      hasUnpublishedChanges: keepUnpublished && this.quizInfo.hasUnpublishedChanges,
    };
  }

  private markUnpublished(): void {
    this.changeSeq += 1;
    if (this.quizInfo && !this.quizInfo.hasUnpublishedChanges) this.quizInfo = { ...this.quizInfo, hasUnpublishedChanges: true };
  }

  /** Track structureRevision; a jump beyond what we expect means we missed events → resync. */
  private noteStructure(rev: number, isIncrement: boolean): void {
    if (typeof rev !== 'number') return;
    if (rev > this.structureRevision + (isIncrement ? 1 : 0)) this.scheduleResync(300);
    if (rev > this.structureRevision) this.structureRevision = rev;
  }

  private insertQuestion(q: Question, flash: boolean): void {
    const s = newQState(q);
    this.qs.set(q.id, s);
    const idx = Math.max(0, Math.min(typeof q.position === 'number' ? q.position : this.order.length, this.order.length));
    this.order = [...this.order.slice(0, idx), q.id, ...this.order.slice(idx)];
    if (flash && q.updatedBy && q.updatedBy.userId !== this.userId) this.flash(s, q.updatedBy.displayName);
  }

  /** Remove a question locally; offers a restore when it held unsaved work. */
  private removeQuestion(s: QState, offerRestore: boolean): void {
    const id = s.view.id;
    const index = this.order.indexOf(id);
    const unsaved = s.editSeq !== s.savedSeq || s.view.conflict !== null;
    this.clearQTimers(s);
    this.qs.delete(id);
    this.order = this.order.filter((x) => x !== id);
    if (offerRestore && unsaved) {
      const content = contentOf(s.view.local);
      const after = index > 0 ? (this.order[index - 1] ?? null) : null;
      this.notify({
        tone: 'warning',
        title: 'A question you were editing was deleted',
        message: `Someone else deleted question ${index + 1} while you had unsaved changes.`,
        sticky: true,
        action: { label: 'Restore my version', onClick: () => void this.restoreQuestion(content, after) },
      });
    }
  }

  private applyRemoteQuestion(s: QState, q: Question): void {
    if (q.revision <= s.view.server.revision) return;
    if (s.inFlight) {
      // Could be the echo of our own save; decide once the response arrives.
      if (!s.pendingRemote || q.revision > s.pendingRemote.revision) s.pendingRemote = q;
      return;
    }
    if (s.view.conflict) {
      if (q.revision > s.view.conflict.revision) s.view = { ...s.view, conflict: q };
      return;
    }
    const by = q.updatedBy;
    const name = by ? (by.userId === this.userId ? 'your other tab' : by.displayName) : 'a co-editor';
    if (s.editSeq !== s.savedSeq) {
      // Keep our base revision so the next save gets a 409 and the user decides.
      s.view = { ...s.view, remoteChangeBy: name };
      if (!s.view.retrying && !this.deleting.has(s.view.id)) this.scheduleSave(s, 150);
      return;
    }
    s.view = { ...s.view, server: q, local: contentOf(q), dirty: false, error: null, remoteChangeBy: null };
    if (by && by.userId !== this.userId) this.flash(s, by.displayName);
  }

  private flash(s: QState, name: string): void {
    s.flashTimer = clearTimer(s.flashTimer);
    s.view = { ...s.view, updatedBy: name };
    s.flashTimer = setTimeout(() => {
      s.flashTimer = null;
      if (this.qs.get(s.view.id) !== s) return;
      s.view = { ...s.view, updatedBy: null };
      this.emit();
    }, FLASH_MS);
  }

  private applyRemoteMeta(m: QuizMeta): void {
    const ms = this.meta;
    if (!ms || !m || typeof m.metaRevision !== 'number') return;
    if (m.metaRevision <= ms.view.metaRevision) return;
    if (this.quizInfo && m.hasUnpublishedChanges) this.markUnpublished();
    if (ms.inFlight) {
      if (!ms.pendingRemote || m.metaRevision > ms.pendingRemote.metaRevision) ms.pendingRemote = m;
      return;
    }
    if (ms.editSeq !== ms.savedSeq) {
      // Our PATCH will 409 and merge field by field (resolveMetaConflict); surface it soon.
      if (!ms.view.retrying) this.scheduleMetaSave(150);
      return;
    }
    ms.view = {
      ...ms.view,
      title: m.title,
      description: m.description,
      serverTitle: m.title,
      serverDescription: m.description,
      metaRevision: m.metaRevision,
      dirty: false,
      error: null,
    };
  }

  // -------------------------------------------------------------------------
  // Resync
  // -------------------------------------------------------------------------

  private scheduleResync(delayMs: number): void {
    if (!this.ready()) return;
    if (this.resyncTimer !== null) return;
    this.resyncTimer = setTimeout(() => {
      this.resyncTimer = null;
      void this.resync();
    }, delayMs);
  }

  /** Fetch the draft and merge it (respecting local unsaved edits and revisions). */
  resync(): Promise<void> {
    if (!this.ready()) return Promise.resolve();
    if (this.resyncing) {
      this.resyncAgain = true;
      return this.resyncing;
    }
    this.resyncing = (async () => {
      try {
        const seq = this.changeSeq;
        const { quiz } = await apiGet<{ quiz: QuizDraft }>(quizApi(this.quizId));
        if (!this.ready()) return;
        this.merge(quiz, seq);
        this.emit();
      } catch (err) {
        if (err instanceof ApiError && (err.status === 404 || err.status === 403)) this.revoke();
        // Network errors: the next reconnect / event gap resyncs again.
      } finally {
        this.resyncing = null;
        if (this.resyncAgain) {
          this.resyncAgain = false;
          this.scheduleResync(200);
        }
      }
    })();
    return this.resyncing;
  }

  /** `seqAtSend`: changeSeq when the GET was sent — a change seen since may be missing from `d`. */
  private merge(d: QuizDraft, seqAtSend: number): void {
    if (this.quizInfo) {
      const changedSince = this.changeSeq !== seqAtSend && this.quizInfo.hasUnpublishedChanges;
      this.quizInfo = {
        ...this.quizInfo,
        role: d.role,
        ownerName: d.ownerName,
        status: d.status,
        publishedVersion: d.publishedVersion,
        hasUnpublishedChanges: d.hasUnpublishedChanges || this.hasUnsavedChanges() || changedSince,
      };
    }
    this.applyRemoteMeta({
      id: d.id,
      title: d.title,
      description: d.description,
      metaRevision: d.metaRevision,
      hasUnpublishedChanges: d.hasUnpublishedChanges,
      updatedAt: d.updatedAt,
    });
    // A response older than our structural knowledge must not undo newer adds / deletes.
    const fresh = d.structureRevision >= this.structureRevision;
    for (const q of d.questions) {
      const s = this.qs.get(q.id);
      if (s) this.applyRemoteQuestion(s, q);
      else if (fresh && !this.deleted.has(q.id) && !this.deleting.has(q.id)) this.insertQuestion(q, false);
    }
    if (fresh) {
      const serverIds = new Set(d.questions.map((q) => q.id));
      for (const [id, s] of [...this.qs]) {
        if (serverIds.has(id)) continue;
        this.deleted.add(id);
        this.removeQuestion(s, !this.deleting.has(id));
      }
      if (!this.orderBusy) this.order = d.questions.map((q) => q.id).filter((id) => this.qs.has(id));
      this.structureRevision = d.structureRevision;
    }
  }

  // -------------------------------------------------------------------------
  // Question edits + autosave
  // -------------------------------------------------------------------------

  /** Apply a local edit (functional update, so async callers never use stale content). */
  editQuestion(id: string, update: (content: QuestionContent) => QuestionContent): void {
    const s = this.qs.get(id);
    if (s && this.stopped && this.uploads > 0 && this.loaded && !this.accessRevoked) {
      // An image upload finished after the user left the editor (see beginUpload): save it directly.
      this.saveDetached(id, update);
      return;
    }
    if (!s || !this.canSave() || this.deleting.has(id)) return;
    const next = update(s.view.local);
    if (next === s.view.local) return;
    s.editSeq += 1;
    s.view = { ...s.view, local: next, dirty: true, updatedBy: null };
    s.flashTimer = clearTimer(s.flashTimer);
    // While offline the backoff timer will send the latest content; during a conflict we wait for a decision.
    if (!s.view.conflict && !s.view.retrying) this.scheduleSave(s);
    this.emit();
  }

  private scheduleSave(s: QState, delayMs = AUTOSAVE_DELAY_MS): void {
    s.timer = clearTimer(s.timer);
    s.timer = setTimeout(() => {
      s.timer = null;
      void this.saveQuestion(s.view.id);
    }, delayMs);
  }

  private clearQTimers(s: QState): void {
    s.timer = clearTimer(s.timer);
    s.retryTimer = clearTimer(s.retryTimer);
    s.flashTimer = clearTimer(s.flashTimer);
  }

  private saveQuestion(id: string): Promise<void> {
    const s = this.qs.get(id);
    if (!s || !this.canSave() || this.deleting.has(id)) return Promise.resolve();
    if (s.inFlight) return s.inFlight; // its completion re-schedules if more edits arrived
    if (s.editSeq === s.savedSeq || s.view.conflict) return Promise.resolve();
    s.timer = clearTimer(s.timer);
    s.retryTimer = clearTimer(s.retryTimer);
    const sentSeq = s.editSeq;
    const body: QuestionInput = { ...s.view.local, baseRevision: s.view.server.revision };
    s.view = { ...s.view, saving: true, retrying: false, error: null };
    this.emit();
    const request = apiPut<{ question: Question }>(quizApi(this.quizId, `/questions/${encodeURIComponent(id)}`), body).then(
      (res) => this.onQuestionSaved(s, sentSeq, res.question),
      (err: unknown) => this.onQuestionSaveFailed(s, err),
    );
    s.inFlight = request;
    return request;
  }

  private onQuestionSaved(s: QState, sentSeq: number, saved: Question): void {
    s.inFlight = null;
    if (this.stopped || this.qs.get(s.view.id) !== s) return;
    s.attempt = 0;
    s.savedSeq = Math.max(s.savedSeq, sentSeq);
    const server = saved && saved.revision >= s.view.server.revision ? saved : s.view.server;
    // Local content is kept as typed (the server may trim whitespace mid-sentence).
    s.view = { ...s.view, server, saving: false, retrying: false, error: null, dirty: s.editSeq !== s.savedSeq, remoteChangeBy: null };
    this.markUnpublished();
    const pending = s.pendingRemote;
    s.pendingRemote = null;
    if (pending && pending.revision > s.view.server.revision) this.applyRemoteQuestion(s, pending);
    if (s.editSeq !== s.savedSeq && !s.view.conflict && s.timer === null) this.scheduleSave(s);
    this.emit();
  }

  private onQuestionSaveFailed(s: QState, err: unknown): void {
    s.inFlight = null;
    if (this.stopped || this.qs.get(s.view.id) !== s) return;
    const id = s.view.id;
    if (err instanceof ApiError && err.status === 409) {
      const current = (err.details as Partial<QuestionConflictDetails> | undefined)?.current;
      if (current && current.id === id) {
        const pending = s.pendingRemote;
        s.pendingRemote = null;
        const theirs = pending && pending.revision > current.revision ? pending : current;
        if (sameContent(contentOf(theirs), s.view.local)) {
          // Both sides ended up identical: nothing to decide.
          s.savedSeq = s.editSeq;
          s.view = { ...s.view, server: theirs, saving: false, dirty: false, conflict: null, remoteChangeBy: null };
        } else {
          s.view = { ...s.view, saving: false, conflict: theirs };
        }
      } else {
        s.view = { ...s.view, saving: false };
        this.scheduleResync(0);
      }
    } else if (isRetryable(err)) {
      s.attempt += 1;
      s.view = { ...s.view, saving: false, retrying: true };
      s.retryTimer = clearTimer(s.retryTimer);
      s.retryTimer = setTimeout(() => {
        s.retryTimer = null;
        void this.saveQuestion(id);
      }, backoffMs(s.attempt));
      const pending = s.pendingRemote;
      s.pendingRemote = null;
      if (pending) this.applyRemoteQuestion(s, pending);
    } else if (err instanceof ApiError && err.status === 404) {
      // The question (or the whole quiz) is gone: a resync finds out which and offers a restore.
      s.view = { ...s.view, saving: false };
      this.scheduleResync(0);
    } else {
      const message = errorMessage(err);
      s.view = { ...s.view, saving: false, error: message };
      const n = this.order.indexOf(id) + 1;
      this.notify({ tone: 'error', title: n > 0 ? `Couldn’t save question ${n}` : 'Couldn’t save a question', message });
    }
    this.emit();
  }

  /** Resolve a 409: keep local edits on top of their version, or adopt theirs. */
  resolveConflict(id: string, choice: 'mine' | 'theirs'): void {
    const s = this.qs.get(id);
    if (!s || !s.view.conflict) return;
    const theirs = s.view.conflict;
    if (choice === 'mine') {
      s.view = { ...s.view, server: theirs, conflict: null, remoteChangeBy: null };
      this.emit();
      void this.saveQuestion(id);
    } else {
      s.timer = clearTimer(s.timer);
      s.retryTimer = clearTimer(s.retryTimer);
      s.savedSeq = s.editSeq;
      s.view = { ...s.view, server: theirs, local: contentOf(theirs), conflict: null, dirty: false, error: null, remoteChangeBy: null, retrying: false };
      this.emit();
    }
  }

  /** Save one question now (cancels its debounce). Resolves when nothing more can be done right away. */
  async flushQuestion(id: string): Promise<void> {
    for (let i = 0; i < 4; i++) {
      const s = this.qs.get(id);
      if (!s || !this.canSave()) return;
      if (s.inFlight) {
        await s.inFlight;
        continue;
      }
      if (s.editSeq === s.savedSeq || s.view.conflict || (s.view.error && i > 0)) return;
      await this.saveQuestion(id);
      if (s.view.retrying) return;
    }
  }

  /** Retry everything waiting on a backoff timer (connectivity came back). */
  retryAllNow(): void {
    if (!this.canSave()) return;
    for (const s of this.qs.values()) if (s.view.retrying && !s.inFlight) void this.saveQuestion(s.view.id);
    if (this.meta?.view.retrying && !this.meta.inFlight) void this.saveMeta();
  }

  /** Retry a question whose save failed with a non-network error. */
  retryQuestion(id: string): void {
    void this.saveQuestion(id);
  }

  // -------------------------------------------------------------------------
  // Quiz meta (title / description)
  // -------------------------------------------------------------------------

  editMeta(patch: MetaPatch): void {
    const ms = this.meta;
    if (!ms || !this.canSave()) return;
    const next = { ...ms.view, ...patch };
    if (next.title === ms.view.title && next.description === ms.view.description) return;
    ms.editSeq += 1;
    for (const f of META_FIELDS) if (next[f] !== ms.view[f]) ms.fieldSeq[f] = ms.editSeq;
    ms.view = { ...next, dirty: true };
    if (!ms.view.retrying) this.scheduleMetaSave();
    this.emit();
  }

  private scheduleMetaSave(delayMs = AUTOSAVE_DELAY_MS): void {
    const ms = this.meta;
    if (!ms) return;
    ms.timer = clearTimer(ms.timer);
    ms.timer = setTimeout(() => {
      if (this.meta) this.meta.timer = null;
      void this.saveMeta();
    }, delayMs);
  }

  private saveMeta(): Promise<void> {
    const ms = this.meta;
    if (!ms || !this.canSave()) return Promise.resolve();
    if (ms.inFlight) return ms.inFlight;
    if (ms.editSeq === ms.savedSeq) return Promise.resolve();
    ms.timer = clearTimer(ms.timer);
    ms.retryTimer = clearTimer(ms.retryTimer);
    const sentSeq = ms.editSeq;
    const mine = { title: ms.view.title, description: ms.view.description };
    ms.view = { ...ms.view, saving: true, retrying: false, error: null };
    this.emit();
    const request = apiPatch<{ quiz: QuizMeta }>(quizApi(this.quizId), { ...mine, baseRevision: ms.view.metaRevision }).then(
      (res) => this.onMetaSaved(ms, sentSeq, res.quiz),
      (err: unknown) => this.onMetaSaveFailed(ms, sentSeq, err),
    );
    ms.inFlight = request;
    return request;
  }

  private onMetaSaved(ms: MetaState, sentSeq: number, saved: QuizMeta): void {
    ms.inFlight = null;
    if (this.stopped || this.meta !== ms) return;
    ms.attempt = 0;
    ms.savedSeq = Math.max(ms.savedSeq, sentSeq);
    const newer = saved && saved.metaRevision >= ms.view.metaRevision;
    ms.view = {
      ...ms.view,
      serverTitle: newer ? saved.title : ms.view.serverTitle,
      serverDescription: newer ? saved.description : ms.view.serverDescription,
      metaRevision: newer ? saved.metaRevision : ms.view.metaRevision,
      saving: false,
      retrying: false,
      error: null,
      dirty: ms.editSeq !== ms.savedSeq,
    };
    this.markUnpublished();
    const pending = ms.pendingRemote;
    ms.pendingRemote = null;
    if (pending) this.applyRemoteMeta(pending);
    if (ms.editSeq !== ms.savedSeq && ms.timer === null) this.scheduleMetaSave();
    this.emit();
  }

  private onMetaSaveFailed(ms: MetaState, sentSeq: number, err: unknown): void {
    ms.inFlight = null;
    if (this.stopped || this.meta !== ms) return;
    if (err instanceof ApiError && err.status === 409) {
      const current = (err.details as Partial<MetaConflictDetails> | undefined)?.current;
      const pending = ms.pendingRemote;
      ms.pendingRemote = null;
      if (current) {
        const theirs = pending && pending.metaRevision > current.metaRevision ? pending : current;
        this.resolveMetaConflict(ms, theirs, sentSeq);
      } else {
        ms.view = { ...ms.view, saving: false };
        this.scheduleResync(0);
      }
    } else if (isRetryable(err)) {
      ms.attempt += 1;
      ms.view = { ...ms.view, saving: false, retrying: true };
      ms.retryTimer = clearTimer(ms.retryTimer);
      ms.retryTimer = setTimeout(() => {
        ms.retryTimer = null;
        void this.saveMeta();
      }, backoffMs(ms.attempt));
    } else if (err instanceof ApiError && (err.status === 404 || err.status === 403)) {
      ms.view = { ...ms.view, saving: false };
      this.scheduleResync(0);
    } else {
      const message = errorMessage(err);
      ms.view = { ...ms.view, saving: false, error: message };
      this.notify({ tone: 'error', title: 'Couldn’t save the title', message });
    }
    this.emit();
  }

  /**
   * 409 on title/description: three-way merge against the values the local edits started from
   * (serverTitle / serverDescription). A field only one side changed keeps that side's value, so
   * edits to different fields both survive (and ours is re-saved) without bothering anyone.
   * A field both sides changed differently is a real conflict, decided per field:
   *  - field untouched since the save was sent → adopt theirs, offer "Use mine instead" for it;
   *  - user typed in that field while the save was in flight → keep what's in the input (never
   *    yank text mid-typing), save it on their revision and offer "Use theirs instead".
   * Typing in one field never makes us push our stale value of the other field over theirs.
   */
  private resolveMetaConflict(ms: MetaState, theirs: QuizMeta, sentSeq: number): void {
    const v = ms.view;
    const local: Record<MetaField, string> = { title: v.title, description: v.description };
    const base: Record<MetaField, string> = { title: v.serverTitle, description: v.serverDescription };
    const merged = { ...local };
    const adopted: MetaField[] = []; // conflicts resolved to theirs
    const kept: MetaField[] = []; // conflicts in a field typed in mid-save: kept ours
    for (const f of META_FIELDS) {
      // They didn't change it, or both ended up the same: keep ours exactly as typed.
      if (sameText(theirs[f], base[f]) || sameText(local[f], theirs[f])) continue;
      if (sameText(local[f], base[f])) merged[f] = theirs[f]; // only they changed it
      else if (ms.fieldSeq[f] > sentSeq) kept.push(f);
      else {
        adopted.push(f);
        merged[f] = theirs[f];
      }
    }
    const dirty = !sameText(merged.title, theirs.title) || !sameText(merged.description, theirs.description);
    if (!dirty) ms.savedSeq = ms.editSeq;
    ms.view = {
      ...v,
      title: merged.title,
      description: merged.description,
      serverTitle: theirs.title,
      serverDescription: theirs.description,
      metaRevision: theirs.metaRevision,
      saving: false,
      dirty,
      error: null,
    };
    // Re-save what we kept on top of their revision (a pending debounce will do it otherwise).
    if (dirty && ms.timer === null) this.scheduleMetaSave(0);
    if (adopted.length > 0) {
      const mine = pickMeta(local, adopted);
      this.notify({
        tone: 'warning',
        title: `Someone else changed ${fieldsLabel(adopted)}`,
        message: `We kept their version. ${describeMeta(mine, 'Your')}.`,
        sticky: true,
        action: { label: 'Use mine instead', onClick: () => this.applyMetaChoice(mine) },
      });
    }
    if (kept.length > 0) {
      const theirsPatch = pickMeta(theirs, kept);
      this.notify({
        tone: 'warning',
        title: `Someone else changed ${fieldsLabel(kept)} too`,
        message: `We kept what you typed. ${describeMeta(theirsPatch, 'Their')}.`,
        sticky: true,
        action: { label: 'Use theirs instead', onClick: () => this.applyMetaChoice(theirsPatch) },
      });
    }
  }

  /** Notice action for a meta conflict. The toast outlives the editor, so this also works after stop(). */
  private applyMetaChoice(patch: MetaPatch): void {
    if (this.ready()) this.editMeta(patch);
    else void this.saveMetaDetached(patch);
  }

  private async saveMetaDetached(patch: MetaPatch): Promise<void> {
    if (!this.loaded || this.accessRevoked) {
      this.notify({ tone: 'error', title: 'Couldn’t save your choice', message: 'You no longer have access to this quiz.' });
      return;
    }
    try {
      await this.exitFlush;
      const { quiz } = await apiGet<{ quiz: QuizDraft }>(quizApi(this.quizId));
      await apiPatch(quizApi(this.quizId), { title: quiz.title, description: quiz.description, ...patch, baseRevision: quiz.metaRevision });
      this.notify({ tone: 'success', message: 'Saved the version you chose.' });
    } catch (err) {
      this.notify({ tone: 'error', title: 'Couldn’t save your choice', message: errorMessage(err) });
    }
  }

  retryMeta(): void {
    void this.saveMeta();
  }

  private async flushMeta(): Promise<void> {
    for (let i = 0; i < 4; i++) {
      const ms = this.meta;
      if (!ms || !this.canSave()) return;
      if (ms.inFlight) {
        await ms.inFlight;
        continue;
      }
      if (ms.editSeq === ms.savedSeq || (ms.view.error && i > 0)) return;
      await this.saveMeta();
      if (ms.view.retrying) return;
    }
  }

  // -------------------------------------------------------------------------
  // Structure: add / duplicate / delete / reorder
  // -------------------------------------------------------------------------

  /** Create a question (after `afterId`, or at the end). Returns the new id, or null on failure. */
  async addQuestion(type: QuestionType, afterId: string | null): Promise<string | null> {
    if (!this.canSave()) return null;
    try {
      const res = await apiPost<{ question: Question; structureRevision: number }>(quizApi(this.quizId, '/questions'), {
        type,
        afterQuestionId: afterId,
      });
      if (!this.ready()) return null;
      if (!this.qs.has(res.question.id) && !this.deleted.has(res.question.id)) this.insertQuestion(res.question, false);
      this.noteStructure(res.structureRevision, true);
      this.markUnpublished();
      this.emit();
      return res.question.id;
    } catch (err) {
      this.notify({ tone: 'error', title: 'Couldn’t add a question', message: errorMessage(err) });
      return null;
    }
  }

  /** Duplicate a question (its unsaved edits are saved first so the copy matches the screen). */
  async duplicateQuestion(id: string): Promise<string | null> {
    if (!this.canSave()) return null;
    await this.flushQuestion(id);
    const s = this.qs.get(id);
    if (!s) return null;
    if (s.editSeq !== s.savedSeq || s.view.conflict) {
      this.notify({ tone: 'warning', title: 'Not duplicated yet', message: 'This question has changes that aren’t saved. Once they’re saved, try again.' });
      return null;
    }
    try {
      const res = await apiPost<{ question: Question; structureRevision: number }>(
        quizApi(this.quizId, `/questions/${encodeURIComponent(id)}/duplicate`),
      );
      if (!this.ready()) return null;
      if (!this.qs.has(res.question.id) && !this.deleted.has(res.question.id)) this.insertQuestion(res.question, false);
      this.noteStructure(res.structureRevision, true);
      this.markUnpublished();
      this.emit();
      return res.question.id;
    } catch (err) {
      this.notify({ tone: 'error', title: 'Couldn’t duplicate the question', message: errorMessage(err) });
      return null;
    }
  }

  /** Delete a question. Throws on failure (so a ConfirmDialog can show the error). */
  async deleteQuestion(id: string): Promise<void> {
    const s = this.qs.get(id);
    if (!s || !this.canSave()) return;
    this.deleting.add(id);
    s.timer = clearTimer(s.timer);
    s.retryTimer = clearTimer(s.retryTimer);
    try {
      const res = await apiDelete<{ structureRevision: number }>(quizApi(this.quizId, `/questions/${encodeURIComponent(id)}`));
      this.deleted.add(id);
      const current = this.qs.get(id);
      if (current) this.removeQuestion(current, false);
      if (res && typeof res.structureRevision === 'number') this.noteStructure(res.structureRevision, true);
      this.markUnpublished();
      this.emit();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        // Already gone (deleted by someone else a moment ago).
        this.deleted.add(id);
        const current = this.qs.get(id);
        if (current) this.removeQuestion(current, false);
        this.emit();
        return;
      }
      // Still here: resume autosaving any pending edits.
      const current = this.qs.get(id);
      if (current && current.editSeq !== current.savedSeq && !current.view.conflict) this.scheduleSave(current);
      throw err;
    } finally {
      this.deleting.delete(id);
    }
  }

  /**
   * Recreate a question deleted by someone else from the local copy. Runs from a toast that
   * outlives the editor, so after stop() it still makes the HTTP calls (only the local
   * bookkeeping is skipped) — and it never fails silently.
   */
  private async restoreQuestion(content: QuestionContent, afterId: string | null): Promise<void> {
    if (!this.loaded || this.accessRevoked) {
      this.notify({ tone: 'error', title: 'Couldn’t restore the question', message: 'You no longer have access to this quiz.' });
      return;
    }
    try {
      const anchor = afterId && this.qs.has(afterId) ? afterId : null;
      const res = await apiPost<{ question: Question; structureRevision: number }>(quizApi(this.quizId, '/questions'), {
        type: content.type,
        afterQuestionId: anchor,
      });
      if (this.ready()) {
        if (!this.qs.has(res.question.id)) this.insertQuestion(res.question, false);
        this.noteStructure(res.structureRevision, true);
      }
      // Image keys stay valid: media rows belong to the quiz, not the question.
      const restored = await apiPut<{ question: Question }>(quizApi(this.quizId, `/questions/${encodeURIComponent(res.question.id)}`), {
        ...content,
        options: content.options.map((o) => ({ ...o, id: newClientId() })),
        baseRevision: res.question.revision,
      } satisfies QuestionInput);
      if (this.ready()) {
        const s = this.qs.get(res.question.id);
        if (s && !s.inFlight && s.editSeq === s.savedSeq && restored.question.revision > s.view.server.revision) {
          s.view = { ...s.view, server: restored.question, local: contentOf(restored.question) };
        }
        this.markUnpublished();
        this.emit();
      }
      this.notify({ tone: 'success', message: 'Your version of the question was restored.' });
    } catch (err) {
      this.notify({ tone: 'error', title: 'Couldn’t restore the question', message: errorMessage(err) });
    }
  }

  /** Optimistically reorder; PUTs are serialised and the last one wins. */
  reorder(ids: string[]): void {
    if (!this.canSave()) return;
    if (ids.length === this.order.length && ids.every((id, i) => id === this.order[i])) return;
    this.order = [...ids];
    this.pendingOrder = [...ids];
    this.markUnpublished();
    this.emit();
    if (!this.orderBusy) void this.pumpOrder();
  }

  /** Move a question up (-1) or down (+1). Returns false at the edges. */
  move(id: string, delta: -1 | 1): boolean {
    const from = this.order.indexOf(id);
    const to = from + delta;
    if (from === -1 || to < 0 || to >= this.order.length) return false;
    const next = [...this.order];
    next.splice(from, 1);
    next.splice(to, 0, id);
    this.reorder(next);
    return true;
  }

  private async pumpOrder(): Promise<void> {
    this.orderBusy = true;
    try {
      while (this.pendingOrder && this.canSave()) {
        const ids = this.pendingOrder;
        this.pendingOrder = null;
        try {
          const res = await apiPut<{ questionIds: string[]; structureRevision: number }>(quizApi(this.quizId, '/order'), { questionIds: ids });
          if (!this.ready()) return;
          this.noteStructure(res.structureRevision, true);
          if (!this.pendingOrder) {
            const known = new Set(this.order);
            const sameSet = res.questionIds.length === this.order.length && res.questionIds.every((id) => known.has(id));
            if (sameSet) this.order = [...res.questionIds];
            else this.scheduleResync(0);
          }
          this.emit();
        } catch (err) {
          if (!this.ready()) return;
          this.pendingOrder = null;
          if (err instanceof ApiError && err.status === 409) {
            this.notify({
              tone: 'info',
              title: 'The question list changed',
              message: 'Someone added or removed a question while you were reordering, so the list was refreshed. Try the move again.',
            });
          } else {
            this.notify({ tone: 'error', title: 'Couldn’t save the new order', message: errorMessage(err) });
          }
          this.orderBusy = false;
          this.emit();
          await this.resync();
          return;
        }
      }
    } finally {
      this.orderBusy = false;
      // A co-editor's reorder committed after our last one: theirs is the current order. Its
      // broadcast was skipped while we were busy and our response showed no gap, so fetch it.
      if (this.remoteOrderRevWhileBusy > this.structureRevision) this.scheduleResync(0);
      this.remoteOrderRevWhileBusy = 0;
      this.emit();
    }
  }

  // -------------------------------------------------------------------------
  // Flush / publish
  // -------------------------------------------------------------------------

  hasUnsavedChanges(): boolean {
    if (this.uploads > 0) return true;
    const m = this.meta;
    if (m && (m.editSeq !== m.savedSeq || m.inFlight)) return true;
    for (const s of this.qs.values()) if (s.editSeq !== s.savedSeq || s.inFlight || s.view.conflict) return true;
    return this.pendingOrder !== null || this.orderBusy;
  }

  /**
   * Track an image upload: it counts as unsaved work (leave guard, beforeunload, flushAll) until
   * the returned function is called — after the uploaded key has been applied with editQuestion,
   * or after the upload failed. If the editor is stopped meanwhile, that late edit is still saved.
   */
  beginUpload = (): (() => void) => {
    this.uploads += 1;
    this.emit();
    let finished = false;
    return () => {
      if (finished) return;
      finished = true;
      this.uploads -= 1;
      this.emit();
    };
  };

  /**
   * After stop(): save a late edit (an upload that finished) straight to the server. Queued behind
   * stop()'s last-chance saves and earlier late edits, so each builds on the latest revision.
   */
  private saveDetached(id: string, update: (content: QuestionContent) => QuestionContent): void {
    this.exitFlush = this.exitFlush.then(() => this.putDetached(id, update));
  }

  private async putDetached(id: string, update: (content: QuestionContent) => QuestionContent): Promise<void> {
    try {
      const { quiz } = await apiGet<{ quiz: QuizDraft }>(quizApi(this.quizId));
      const q = quiz.questions.find((x) => x.id === id);
      if (!q) return; // deleted meanwhile
      const body: QuestionInput = { ...update(contentOf(q)), baseRevision: q.revision };
      await apiPut(quizApi(this.quizId, `/questions/${encodeURIComponent(id)}`), body);
    } catch (err) {
      this.notify({ tone: 'error', title: 'Couldn’t add the uploaded image', message: errorMessage(err) });
    }
  }

  unsavedSummary(): UnsavedSummary {
    let conflicts = 0;
    let offline = 0;
    let errors = 0;
    let pending = 0;
    const uploading = this.uploads;
    const m = this.meta;
    if (m) {
      if (m.view.retrying) offline += 1;
      else if (m.view.error) errors += 1;
      else if (m.editSeq !== m.savedSeq || m.inFlight) pending += 1;
    }
    for (const s of this.qs.values()) {
      if (s.view.conflict) conflicts += 1;
      else if (s.view.retrying) offline += 1;
      else if (s.view.error) errors += 1;
      else if (s.editSeq !== s.savedSeq || s.inFlight) pending += 1;
    }
    return { ok: conflicts + offline + errors + pending + uploading === 0, conflicts, offline, errors, pending, uploading };
  }

  /**
   * Save everything now and wait. Image uploads in progress are awaited first (their result is an
   * edit to save) for up to `uploadWaitMs`; any still running are then reported as `uploading`.
   */
  async flushAll(uploadWaitMs = UPLOAD_WAIT_MS): Promise<UnsavedSummary> {
    const deadline = Date.now() + uploadWaitMs;
    while (this.uploads > 0 && !this.stopped && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    await Promise.all([this.flushMeta(), ...[...this.qs.keys()].map((id) => this.flushQuestion(id))]);
    while (this.orderBusy) await new Promise((r) => setTimeout(r, 50));
    return this.unsavedSummary();
  }

  /**
   * Fetch the draft now and return the server's publish state. Start live game decides whether to
   * publish from this, never from a flag that may be stale.
   */
  async refreshPublishState(): Promise<QuizInfo | null> {
    if (!this.ready()) return null;
    const seq = this.changeSeq;
    const { quiz } = await apiGet<{ quiz: QuizDraft }>(quizApi(this.quizId));
    if (!this.ready()) return null;
    this.merge(quiz, seq);
    this.emit();
    return this.quizInfo;
  }

  /** Save pending edits, then publish. */
  async publish(): Promise<PublishOutcome> {
    if (!this.canSave()) return { kind: 'error', message: 'You no longer have access to this quiz.' };
    const summary = await this.flushAll();
    if (!summary.ok) return { kind: 'unsaved', summary, message: describeUnsaved(summary) };
    try {
      const seq = this.changeSeq;
      const res = await apiPost<{ version: number; publishedAt: number }>(quizApi(this.quizId, '/publish'));
      // A change seen while the request was in flight (e.g. a co-editor's save whose broadcast
      // overtook this response) may have landed after the publish: keep the flag and let a resync
      // settle it, so Start live game doesn't skip publishing it.
      const changedSince = this.changeSeq !== seq;
      this.applyPublished(res.version, changedSince);
      if (changedSince) this.scheduleResync(0);
      this.emit();
      return { kind: 'published', version: res.version, publishedAt: res.publishedAt };
    } catch (err) {
      if (err instanceof ApiError && err.status === 422) return { kind: 'invalid', issues: extractIssues(err.details), message: err.message };
      return { kind: 'error', message: errorMessage(err) };
    }
  }

  private flushOnExit(): void {
    if (!this.ready()) return;
    const requests: Promise<unknown>[] = [];
    const m = this.meta;
    if (m?.inFlight) requests.push(m.inFlight);
    else if (m && m.editSeq !== m.savedSeq) {
      requests.push(
        apiPatch(quizApi(this.quizId), { title: m.view.title, description: m.view.description, baseRevision: m.view.metaRevision }).catch(() => undefined),
      );
    }
    for (const s of this.qs.values()) {
      if (s.inFlight) {
        requests.push(s.inFlight);
        continue;
      }
      if (s.editSeq === s.savedSeq || s.view.conflict || this.deleting.has(s.view.id)) continue;
      const body: QuestionInput = { ...s.view.local, baseRevision: s.view.server.revision };
      requests.push(apiPut(quizApi(this.quizId, `/questions/${encodeURIComponent(s.view.id)}`), body).catch(() => undefined));
    }
    this.exitFlush = Promise.allSettled(requests);
  }
}

export function describeUnsaved(summary: UnsavedSummary): string {
  if (summary.conflicts > 0) return 'Resolve the editing conflict first, then try again.';
  if (summary.offline > 0) return 'Some changes couldn’t be saved because you’re offline. They’ll save when the connection is back.';
  if (summary.errors > 0) return 'Some changes couldn’t be saved. Fix the highlighted question and try again.';
  if (summary.uploading > 0) return 'An image is still uploading. Try again once it has finished.';
  if (summary.pending > 0) return 'Changes are still saving. Try again in a moment.';
  return '';
}
