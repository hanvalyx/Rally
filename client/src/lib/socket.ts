import { io, type ManagerOptions, type Socket, type SocketOptions } from 'socket.io-client';

/**
 * Client options shared by every namespace (exported for tests).
 *
 * Transports: Socket.IO's default order — start with HTTP long-polling, then upgrade to
 * WebSocket when the network allows it. Corporate proxies, guest Wi-Fi and TLS-inspecting
 * antivirus often block or break WebSocket upgrades; with polling first the client still
 * connects there (it just stays on polling). `tryAllTransports` additionally falls through
 * to the next transport if the first one cannot open at all.
 */
export const SOCKET_OPTIONS: Partial<ManagerOptions & SocketOptions> = {
  withCredentials: true,
  transports: ['polling', 'websocket'],
  tryAllTransports: true,
  reconnection: true,
  reconnectionDelay: 500,
  reconnectionDelayMax: 4000,
  timeout: 8000,
};

/**
 * Connect to a Socket.IO namespace on the same origin (Vite proxies /socket.io in dev).
 * Cookies are sent automatically, which is how hosts/editors authenticate.
 * Socket.IO reconnects automatically; listen for 'connect' to re-attach/resume.
 */
export function connectNamespace(ns: '/editor' | '/game'): Socket {
  return io(ns, SOCKET_OPTIONS);
}

/** emit with an ack, as a Promise with a timeout. */
export function emitWithAck<T>(socket: Socket, event: string, payload: unknown, timeoutMs = 8000): Promise<T> {
  return new Promise((resolve, reject) => {
    socket.timeout(timeoutMs).emit(event, payload, (err: Error | null, res: T) => {
      if (err) reject(new Error('The server did not respond in time'));
      else resolve(res);
    });
  });
}
