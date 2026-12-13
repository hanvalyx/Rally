/**
 * Publish-before-launch for pages that start a live game without the editor's sync engine (the
 * dashboard). The decision always comes from a fresh GET: a quiz list loaded minutes ago can't know
 * about a co-editor's latest save, and launching on it would run an outdated version.
 * (The editor decides with QuizSyncEngine.refreshPublishState() + publish() instead.)
 */
import type { QuizDraft } from '../../../../shared/types.ts';
import { apiGet, apiPost } from '../../lib/api.ts';
import { quizApi } from './editorModel.ts';

export interface PublishCheck {
  /** The draft as the server has it right now (before the publish below, if any). */
  quiz: QuizDraft;
  /** Set when the quiz was a draft or had unpublished changes, and was just published. */
  published: { version: number; publishedAt: number } | null;
}

/** Publish the quiz if the server says it needs it. Throws ApiError (422 with issues if invalid). */
export async function publishIfNeeded(quizId: string): Promise<PublishCheck> {
  const { quiz } = await apiGet<{ quiz: QuizDraft }>(quizApi(quizId));
  if (quiz.status !== 'draft' && !quiz.hasUnpublishedChanges) return { quiz, published: null };
  const published = await apiPost<{ version: number; publishedAt: number }>(quizApi(quizId, '/publish'));
  return { quiz, published };
}
