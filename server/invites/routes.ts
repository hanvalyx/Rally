/**
 * Invite links (mounted at /api/invites, signed-in users only).
 *   GET  /:token          InvitePreview (always 200; never consumes)
 *   POST /:token/redeem   { quizId, role } | 410 invite_invalid
 * Invite creation / listing / revocation live under /api/quizzes/:id/invites (quiz routes).
 * Paths carrying tokens are redacted in request logs by redactPath().
 */
import { Router } from 'express';
import type { AppContext } from '../context.ts';
import { currentUser, requireUser } from '../auth/session.ts';
import { rateLimitMiddleware } from '../lib/rateLimit.ts';
import { previewInvite, redeemInvite } from './service.ts';

export function invitesRouter(ctx: AppContext): Router {
  const router = Router();
  const redeemLimit = rateLimitMiddleware('invite-redeem', { windowMs: 60_000, max: 20 });

  router.use(requireUser);

  router.get('/:token', (req, res) => {
    const user = currentUser(req);
    res.setHeader('Cache-Control', 'no-store');
    res.json(previewInvite(ctx.db, req.params.token, user.id));
  });

  router.post('/:token/redeem', redeemLimit, (req, res) => {
    const user = currentUser(req);
    const { quizId, role } = redeemInvite(ctx.db, req.params.token, user.id);
    res.json({ quizId, role });
  });

  return router;
}
