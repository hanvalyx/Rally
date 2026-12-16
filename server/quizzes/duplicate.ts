/**
 * Quiz duplication: a fully independent copy owned by the caller.
 *  - new ids for the quiz, its questions and options
 *  - every referenced image is copied to a NEW storage key with a new media row for the new quiz
 *    (so later edits / deletion of either quiz never affect the other)
 *  - the copied bytes count against the caller's image storage quota (media/quota.ts): 413
 *    quota_exceeded before any file is written when they would not fit
 *  - title "Copy of …" (truncated to the limit), never published, no collaborators
 */
import type { AppContext } from '../context.ts';
import { all, run, tx } from '../db/db.ts';
import { newId } from '../lib/crypto.ts';
import { logger } from '../lib/log.ts';
import { LIMITS } from '../../shared/constants.ts';
import type { Question } from '../../shared/types.ts';
import { extOfKey, newMediaKey, type ImageExt } from '../media/image.ts';
import { withMediaQuota } from '../media/quota.ts';
import { insertQuestion, loadQuestions, referencedImageKeys, requireQuizRow } from './repo.ts';

export const DEFAULT_QUIZ_TITLE = 'Untitled quiz';

export function copyTitle(title: string): string {
  return `Copy of ${title.trim() || DEFAULT_QUIZ_TITLE}`.slice(0, LIMITS.quizTitle).trimEnd();
}

interface MediaRow {
  key: string;
  mime: string;
  size_bytes: number;
  width: number;
  height: number;
}

/** Returns the id of the new quiz. */
export async function duplicateQuiz(ctx: AppContext, sourceQuizId: string, userId: string): Promise<string> {
  const { db, storage } = ctx;
  const source = requireQuizRow(db, sourceQuizId);
  const questions = loadQuestions(db, sourceQuizId);

  // 1. Pick the referenced media files that exist and will be copied.
  const referenced = new Set(questions.flatMap(referencedImageKeys));
  const mediaRows = new Map(
    all<MediaRow>(db, 'SELECT key, mime, size_bytes, width, height FROM media WHERE quiz_id = ?', sourceQuizId).map((m) => [m.key, m]),
  );
  const toCopy: { oldKey: string; ext: ImageExt; row: MediaRow }[] = [];
  for (const oldKey of referenced) {
    const row = mediaRows.get(oldKey);
    const ext = extOfKey(oldKey);
    if (!row || !ext || !storage.resolve(oldKey)) {
      // Dangling reference (should not happen thanks to ownership checks): drop the image in the copy.
      logger.warn('duplicate: skipping missing media', { quizId: sourceQuizId });
      continue;
    }
    toCopy.push({ oldKey, ext, row });
  }
  const copyBytes = toCopy.reduce((sum, m) => sum + m.row.size_bytes, 0);

  return withMediaQuota(ctx, userId, copyBytes, async () => {
    // 2. Copy the files (async; outside the transaction).
    const keyMap = new Map<string, { newKey: string; row: MediaRow }>();
    try {
      for (const { oldKey, ext, row } of toCopy) {
        const newKey = newMediaKey(ext);
        await storage.copy(oldKey, newKey);
        keyMap.set(oldKey, { newKey, row });
      }
    } catch (err) {
      await removeFiles(ctx, keyMap);
      throw err;
    }

    const remap = (key: string | null) => (key ? (keyMap.get(key)?.newKey ?? null) : null);

    // 3. Write the new quiz atomically.
    const newQuizId = newId();
    const now = Date.now();
    try {
      tx(db, () => {
        run(
          db,
          `INSERT INTO quizzes (id, owner_id, title, description, meta_revision, structure_revision, published_version,
                                has_unpublished_changes, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, 1, NULL, 1, ?, ?)`,
          newQuizId,
          userId,
          copyTitle(source.title),
          source.description,
          now,
          now,
        );
        for (const { newKey, row } of keyMap.values()) {
          run(
            db,
            `INSERT INTO media (key, quiz_id, uploader_id, mime, size_bytes, width, height, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            newKey,
            newQuizId,
            userId,
            row.mime,
            row.size_bytes,
            row.width,
            row.height,
            now,
          );
        }
        questions.forEach((q: Question, position) => {
          insertQuestion(db, {
            id: newId(),
            quizId: newQuizId,
            position,
            userId,
            now,
            content: {
              type: q.type,
              prompt: q.prompt,
              imageKey: remap(q.imageKey),
              imageAlt: q.imageAlt,
              durationSec: q.durationSec,
              points: q.points,
              explanation: q.explanation,
              // Framing travels with the picture (dropped with it if the file was missing).
              imageDisplay: q.imageDisplay,
              options: q.options.map((o) => ({ ...o, id: newId(), imageKey: remap(o.imageKey) })),
            },
          });
        });
      });
    } catch (err) {
      await removeFiles(ctx, keyMap);
      throw err;
    }
    return newQuizId;
  });
}

async function removeFiles(ctx: AppContext, keyMap: Map<string, { newKey: string }>): Promise<void> {
  for (const { newKey } of keyMap.values()) {
    await ctx.storage.delete(newKey).catch(() => undefined);
  }
}
