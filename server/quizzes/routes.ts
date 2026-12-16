/**
 * Quiz authoring API (mounted at /api/quizzes) — docs/ARCHITECTURE.md §5.
 *
 * Conventions for every content mutation:
 *  - runs in one synchronous tx(): optimistic-concurrency check, write, touchQuiz()
 *    (revision bump + updated_at + has_unpublished_changes = 1)
 *  - after commit, the matching EDITOR_EVENTS payload is broadcast to the quiz room
 *  - 409 bodies carry the current server state in error.details
 */
import { Router, type Request } from 'express';
import type { AppContext } from '../context.ts';
import { publicOrigin } from '../context.ts';
import { run, tx } from '../db/db.ts';
import { currentUser } from '../auth/session.ts';
import { newId } from '../lib/crypto.ts';
import { conflict, notFound, parseBody, tooMany } from '../lib/http.ts';
import { createRateLimiter } from '../lib/rateLimit.ts';
import { broadcastToQuiz, EDITOR_EVENTS } from '../realtime/io.ts';
import { closeQuizForEditors } from '../realtime/editorNamespace.ts';
import { createInvite, listInvites, revokeInvite } from '../invites/service.ts';
import {
  createQuestionSchema,
  createQuizSchema,
  defaultQuestionFields,
  inviteCreateSchema,
  questionInputSchema,
  quizMetaInputSchema,
  reorderSchema,
} from '../../shared/validation.ts';
import type {
  InviteCreated,
  MetaConflictDetails,
  OrderConflictDetails,
  PublicUser,
  Question,
  QuestionConflictDetails,
  QuizCapability,
  QuizRole,
} from '../../shared/types.ts';
import { requireQuizCapability } from './permissions.ts';
import {
  assertMediaOwned,
  assertRoomForQuestion,
  insertQuestion,
  listQuizSummaries,
  loadQuestion,
  loadQuizDraft,
  loadQuizMeta,
  nextImageDisplayColumn,
  questionOrder,
  referencedImageKeys,
  replaceOptions,
  requireQuestionRow,
  requireQuizRow,
  toQuizMeta,
  touchQuiz,
  writeOrder,
} from './repo.ts';
import { publishQuiz, validateDraft } from './snapshots.ts';
import { DEFAULT_QUIZ_TITLE, duplicateQuiz } from './duplicate.ts';
import { listCollaborators, removeCollaborator } from './collaborators.ts';

interface QuizAccess {
  user: PublicUser;
  quizId: string;
  role: QuizRole;
}

export function quizzesRouter(ctx: AppContext): Router {
  const { db } = ctx;
  const router = Router();
  const inviteCreateLimiter = createRateLimiter({ windowMs: 3600_000, max: 30 });
  // Duplicating copies every referenced image file; bound how fast one account can do that.
  const duplicateLimiter = createRateLimiter({ windowMs: 10 * 60_000, max: 10 });

  /** 401 if signed out, 404 if no access, 403 if the role lacks `cap`. */
  const access = (req: Request<{ id: string }>, cap: QuizCapability): QuizAccess => {
    const user = currentUser(req);
    const quizId = req.params.id;
    const role = requireQuizCapability(db, user.id, quizId, cap);
    return { user, quizId, role };
  };

  const emitUpsert = (quizId: string, question: Question, structureRevision: number) =>
    broadcastToQuiz(ctx, quizId, EDITOR_EVENTS.questionUpserted, { question, structureRevision });

  // -------------------------------------------------------------------------
  // Quizzes
  // -------------------------------------------------------------------------

  router.get('/', (req, res) => {
    const user = currentUser(req);
    res.json({ quizzes: listQuizSummaries(db, user.id) });
  });

  router.post('/', (req, res) => {
    const user = currentUser(req);
    const input = parseBody(createQuizSchema, req.body);
    const id = newId();
    const now = Date.now();
    run(
      db,
      `INSERT INTO quizzes (id, owner_id, title, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
      id,
      user.id,
      input.title || DEFAULT_QUIZ_TITLE,
      input.description ?? '',
      now,
      now,
    );
    res.status(201).json({ quiz: loadQuizDraft(db, id, 'owner') });
  });

  router.get('/:id', (req, res) => {
    const { quizId, role } = access(req, 'view');
    res.json({ quiz: loadQuizDraft(db, quizId, role) });
  });

  router.patch('/:id', (req, res) => {
    const { quizId } = access(req, 'edit');
    const input = parseBody(quizMetaInputSchema, req.body);
    const meta = tx(db, () => {
      const row = requireQuizRow(db, quizId);
      if (row.meta_revision !== input.baseRevision) {
        const details: MetaConflictDetails = { current: toQuizMeta(row) };
        throw conflict('The title or description was changed by someone else', details);
      }
      run(db, 'UPDATE quizzes SET title = ?, description = ? WHERE id = ?', input.title, input.description, quizId);
      touchQuiz(db, quizId, { meta: true });
      return loadQuizMeta(db, quizId);
    });
    broadcastToQuiz(ctx, quizId, EDITOR_EVENTS.metaUpdated, meta);
    res.json({ quiz: meta });
  });

  router.delete('/:id', (req, res) => {
    const { quizId } = access(req, 'delete');
    const now = Date.now();
    run(db, 'UPDATE quizzes SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL', now, now, quizId);
    closeQuizForEditors(ctx, quizId);
    res.status(204).end();
  });

  router.post('/:id/duplicate', async (req, res) => {
    const { user, quizId } = access(req, 'duplicate');
    if (!duplicateLimiter.hit(`duplicate:${user.id}`)) throw tooMany('Too many copies made, try again in a few minutes');
    const newQuizId = await duplicateQuiz(ctx, quizId, user.id);
    res.status(201).json({ quiz: loadQuizDraft(db, newQuizId, 'owner') });
  });

  // -------------------------------------------------------------------------
  // Questions
  // -------------------------------------------------------------------------

  router.post('/:id/questions', (req, res) => {
    const { user, quizId } = access(req, 'edit');
    const input = parseBody(createQuestionSchema, req.body);
    const result = tx(db, () => {
      assertRoomForQuestion(db, quizId);
      const order = questionOrder(db, quizId);
      // Unknown anchor (e.g. deleted by a co-editor a moment ago) -> append rather than fail.
      const anchor = input.afterQuestionId ? order.indexOf(input.afterQuestionId) : -1;
      const index = anchor === -1 ? order.length : anchor + 1;
      const id = newId();
      const now = Date.now();
      insertQuestion(db, { id, quizId, position: index, content: defaultQuestionFields(input.type), userId: user.id, now });
      order.splice(index, 0, id);
      writeOrder(db, quizId, order);
      const { structureRevision } = touchQuiz(db, quizId, { structure: true, now });
      return { question: loadQuestion(db, quizId, id)!, structureRevision };
    });
    emitUpsert(quizId, result.question, result.structureRevision);
    res.status(201).json(result);
  });

  router.put('/:id/questions/:qid', (req, res) => {
    const { user, quizId } = access(req, 'edit');
    const qid = req.params.qid;
    const input = parseBody(questionInputSchema, req.body);
    const result = tx(db, () => {
      const row = requireQuestionRow(db, quizId, qid);
      if (row.revision !== input.baseRevision) {
        const details: QuestionConflictDetails = { current: loadQuestion(db, quizId, qid)! };
        throw conflict('This question was changed by someone else', details);
      }
      assertMediaOwned(db, quizId, referencedImageKeys(input));
      const now = Date.now();
      run(
        db,
        `UPDATE questions
            SET type = ?, prompt = ?, image_key = ?, image_alt = ?, duration_sec = ?, points = ?, explanation = ?,
                image_display = ?, revision = revision + 1, updated_by = ?, updated_at = ?
          WHERE id = ?`,
        input.type,
        input.prompt,
        input.imageKey,
        input.imageAlt,
        input.durationSec,
        input.points,
        input.explanation,
        // Omitted = keep (reset if the picture was replaced), null = original look; see repo.ts.
        nextImageDisplayColumn(row, input),
        user.id,
        now,
        qid,
      );
      replaceOptions(db, qid, input.options);
      const { structureRevision } = touchQuiz(db, quizId, { now });
      return { question: loadQuestion(db, quizId, qid)!, structureRevision };
    });
    emitUpsert(quizId, result.question, result.structureRevision);
    res.json({ question: result.question });
  });

  router.delete('/:id/questions/:qid', (req, res) => {
    const { quizId } = access(req, 'edit');
    const qid = req.params.qid;
    const structureRevision = tx(db, () => {
      requireQuestionRow(db, quizId, qid);
      run(db, 'DELETE FROM questions WHERE id = ?', qid); // options cascade
      writeOrder(db, quizId, questionOrder(db, quizId));
      return touchQuiz(db, quizId, { structure: true }).structureRevision;
    });
    broadcastToQuiz(ctx, quizId, EDITOR_EVENTS.questionDeleted, { questionId: qid, structureRevision });
    res.json({ structureRevision });
  });

  router.post('/:id/questions/:qid/duplicate', (req, res) => {
    const { user, quizId } = access(req, 'edit');
    const qid = req.params.qid;
    const result = tx(db, () => {
      const src = loadQuestion(db, quizId, qid);
      if (!src) throw notFound('Question not found');
      assertRoomForQuestion(db, quizId);
      const order = questionOrder(db, quizId);
      const index = order.indexOf(qid) + 1;
      const id = newId();
      const now = Date.now();
      insertQuestion(db, {
        id,
        quizId,
        position: index,
        userId: user.id,
        now,
        content: {
          type: src.type,
          prompt: src.prompt,
          imageKey: src.imageKey,
          imageAlt: src.imageAlt,
          durationSec: src.durationSec,
          points: src.points,
          explanation: src.explanation,
          imageDisplay: src.imageDisplay,
          options: src.options.map((o) => ({ ...o, id: newId() })),
        },
      });
      order.splice(index, 0, id);
      writeOrder(db, quizId, order);
      const { structureRevision } = touchQuiz(db, quizId, { structure: true, now });
      return { question: loadQuestion(db, quizId, id)!, structureRevision };
    });
    emitUpsert(quizId, result.question, result.structureRevision);
    res.status(201).json(result);
  });

  router.put('/:id/order', (req, res) => {
    const { quizId } = access(req, 'edit');
    const input = parseBody(reorderSchema, req.body);
    const result = tx(db, () => {
      const current = questionOrder(db, quizId);
      const currentSet = new Set(current);
      const requested = input.questionIds;
      const sameSet =
        requested.length === current.length && new Set(requested).size === requested.length && requested.every((id) => currentSet.has(id));
      if (!sameSet) {
        const details: OrderConflictDetails = { questionIds: current, structureRevision: requireQuizRow(db, quizId).structure_revision };
        throw conflict('Questions were added or removed by someone else', details);
      }
      writeOrder(db, quizId, requested);
      const { structureRevision } = touchQuiz(db, quizId, { structure: true });
      return { questionIds: [...requested], structureRevision };
    });
    broadcastToQuiz(ctx, quizId, EDITOR_EVENTS.orderUpdated, result);
    res.json(result);
  });

  // -------------------------------------------------------------------------
  // Validation & publishing
  // -------------------------------------------------------------------------

  router.get('/:id/validate', (req, res) => {
    const { quizId } = access(req, 'view');
    res.json({ issues: validateDraft(db, quizId) });
  });

  router.post('/:id/publish', (req, res) => {
    const { user, quizId } = access(req, 'publish');
    const { version, publishedAt } = publishQuiz(db, quizId, user.id);
    broadcastToQuiz(ctx, quizId, EDITOR_EVENTS.published, { version, publishedAt });
    res.json({ version, publishedAt });
  });

  // -------------------------------------------------------------------------
  // Collaborators
  // -------------------------------------------------------------------------

  router.get('/:id/collaborators', (req, res) => {
    const { quizId, role } = access(req, 'view');
    res.json({ collaborators: listCollaborators(ctx, quizId, role) });
  });

  router.delete('/:id/collaborators/:userId', (req, res) => {
    const user = currentUser(req);
    removeCollaborator(ctx, req.params.id, user.id, req.params.userId);
    res.status(204).end();
  });

  // -------------------------------------------------------------------------
  // Invites (owner only)
  // -------------------------------------------------------------------------

  router.get('/:id/invites', (req, res) => {
    const { quizId } = access(req, 'manage_access');
    res.json({ invites: listInvites(db, quizId) });
  });

  router.post('/:id/invites', (req, res) => {
    const { user, quizId } = access(req, 'manage_access');
    if (!inviteCreateLimiter.hit(`invite-create:${user.id}`)) throw tooMany('Too many invites created, try again later');
    const input = parseBody(inviteCreateSchema, req.body);
    const { invite, token } = createInvite(db, { quizId, createdBy: user.id, ...input });
    const body: InviteCreated = { invite, token, url: `${publicOrigin(ctx, req)}/invite/${token}` };
    res.setHeader('Cache-Control', 'no-store');
    res.status(201).json(body);
  });

  router.delete('/:id/invites/:inviteId', (req, res) => {
    const { quizId } = access(req, 'manage_access');
    revokeInvite(db, quizId, req.params.inviteId);
    res.status(204).end();
  });

  return router;
}
