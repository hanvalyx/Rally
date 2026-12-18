/**
 * Application factory. Used by server/index.ts and by integration tests
 * (tests pass a temp database path / upload dir and listen on port 0).
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { loadConfig, type AppConfig } from './config.ts';
import { openDatabase } from './db/db.ts';
import type { AppContext } from './context.ts';
import { createLocalStorage } from './media/storage.ts';
import { createSocketServer } from './realtime/io.ts';
import { errorMiddleware, notFound, redactPath } from './lib/http.ts';
import { csrfGuard } from './lib/origin.ts';
import { setClientIpHeader, setRateLimitDisabled } from './lib/rateLimit.ts';
import { logger } from './lib/log.ts';
import { loadUser, purgeExpiredSessions } from './auth/session.ts';
import { authRouter } from './auth/routes.ts';
import { quizzesRouter } from './quizzes/routes.ts';
import { invitesRouter } from './invites/routes.ts';
import { mediaServeRouter, mediaUploadRouter } from './media/routes.ts';
import { sessionsRouter } from './sessions/routes.ts';
import { castRouter } from './cast/routes.ts';
import { registerEditorNamespace } from './realtime/editorNamespace.ts';
import { registerGameNamespace } from './realtime/gameNamespace.ts';
import { GameManager } from './game/manager.ts';
import type { PublicConfig } from '../shared/types.ts';

export interface RunningApp {
  ctx: AppContext;
  app: express.Express;
  httpServer: http.Server;
  /** Start listening; resolves with the bound port (pass 0 for an ephemeral port). */
  listen(port?: number): Promise<number>;
  close(): Promise<void>;
}

export function createApp(overrides: Partial<AppConfig> = {}): RunningApp {
  const config = loadConfig(overrides);
  setRateLimitDisabled(config.disableRateLimit);
  setClientIpHeader(config.clientIpHeader);

  const db = openDatabase(config.databasePath);
  purgeExpiredSessions(db);
  const storage = createLocalStorage(config.uploadDir);

  const app = express();
  const httpServer = http.createServer(app);
  const io = createSocketServer(httpServer, config);

  const ctx = { config, db, io, storage } as AppContext;
  ctx.games = new GameManager(ctx);

  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          fontSrc: ["'self'", 'data:'],
          connectSrc: ["'self'", 'ws:', 'wss:'],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: config.cookieSecure ? [] : null,
        },
      },
      crossOriginEmbedderPolicy: false,
      referrerPolicy: { policy: 'no-referrer' },
      strictTransportSecurity: config.cookieSecure,
    }),
  );

  if (config.logRequests) {
    app.use((req, res, next) => {
      const start = Date.now();
      res.on('finish', () => {
        if (req.path.startsWith('/media/') || req.path.startsWith('/assets/')) return;
        logger.info('http', { method: req.method, path: redactPath(req.originalUrl), status: res.statusCode, ms: Date.now() - start });
      });
      next();
    });
  }

  app.use(express.json({ limit: '256kb' }));
  app.use(cookieParser());
  app.use(loadUser(db));
  app.use('/api', csrfGuard(config));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, activeSessions: ctx.games.activeCount() });
  });
  // Public, non-secret settings the client mirrors (e.g. the editor's pre-upload size check, and the
  // site's default theme for viewers who never picked one — 'auto' is resolved in the browser).
  app.get('/api/config', (_req, res) => {
    const body: PublicConfig = {
      maxUploadBytes: config.maxUploadBytes,
      signupCodeRequired: config.signupCode !== '',
      defaultTheme: config.defaultTheme,
    };
    res.setHeader('Cache-Control', 'no-cache');
    res.json(body);
  });
  app.use('/api/auth', authRouter(ctx));
  app.use('/api/quizzes', quizzesRouter(ctx));
  app.use('/api/quizzes', mediaUploadRouter(ctx));
  app.use('/api/invites', invitesRouter(ctx));
  app.use('/api/cast', castRouter(ctx));
  app.use('/api', sessionsRouter(ctx));
  app.use('/api', (_req, _res, next) => next(notFound('Unknown API route')));
  app.use('/media', mediaServeRouter(ctx));

  // Serve the built client (production) with SPA fallback.
  const indexHtml = path.join(config.clientDistDir, 'index.html');
  if (fs.existsSync(indexHtml)) {
    app.use(express.static(config.clientDistDir, { index: false, maxAge: '1h' }));
    // SPA fallback for app routes only. Missing build files (/assets/*, anything with a file
    // extension) get a real 404 — after a redeploy an open tab asking for an old chunk must see
    // an error (the client then reloads once) instead of index.html served as JavaScript.
    app.get(/^\/(?!api\/|media\/|socket\.io\/|assets\/)(?!(?:.*\/)?[^/]*\.[a-z0-9]{1,8}$).*/i, (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(indexHtml);
    });
  }

  app.use(errorMiddleware);

  registerEditorNamespace(ctx);
  registerGameNamespace(ctx);
  ctx.games.restoreActiveSessions();

  return {
    ctx,
    app,
    httpServer,
    listen(port = config.port) {
      return new Promise((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(port, () => resolve((httpServer.address() as AddressInfo).port));
      });
    },
    async close() {
      ctx.games.shutdown();
      await new Promise<void>((resolve) => io.close(() => resolve()));
      if (httpServer.listening) await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      db.close();
    },
  };
}
