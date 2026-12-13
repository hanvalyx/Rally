import type { Server as SocketIOServer } from 'socket.io';
import type { AppConfig } from './config.ts';
import type { DB } from './db/db.ts';
import type { MediaStorage } from './media/storage.ts';
import type { GameManager } from './game/manager.ts';

/** Dependencies shared by every router / socket namespace. */
export interface AppContext {
  config: AppConfig;
  db: DB;
  io: SocketIOServer;
  storage: MediaStorage;
  games: GameManager;
}

/** Minimal request shape needed to derive the public origin (Express req or socket handshake). */
export interface OriginSource {
  protocol?: string;
  headers: Record<string, string | string[] | undefined>;
  secure?: boolean;
}

/**
 * Absolute origin used in join/invite/host URLs and QR codes.
 * PUBLIC_URL wins; otherwise the request's own scheme + Host header (so a host who opens
 * the app via a LAN IP gets LAN-reachable join links).
 */
export function publicOrigin(ctx: Pick<AppContext, 'config'>, src?: OriginSource): string {
  if (ctx.config.publicUrl) return ctx.config.publicUrl;
  if (!src) return `http://localhost:${ctx.config.port}`;
  const xfProto = ctx.config.trustProxy ? first(src.headers['x-forwarded-proto']) : undefined;
  const xfHost = ctx.config.trustProxy ? first(src.headers['x-forwarded-host']) : undefined;
  const proto = (xfProto ?? src.protocol ?? (src.secure ? 'https' : 'http')).replace(/:$/, '');
  const host = xfHost ?? first(src.headers.host) ?? `localhost:${ctx.config.port}`;
  return `${proto}://${host}`;
}

function first(v: string | string[] | undefined): string | undefined {
  if (Array.isArray(v)) return v[0];
  return v ? v.split(',')[0].trim() : undefined;
}
