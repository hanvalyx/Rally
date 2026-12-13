/**
 * FE-1: the Socket.IO client must connect on networks that block WebSocket upgrades
 * (polling first), and a connection that keeps failing must surface as 'unreachable'
 * instead of an endless "connecting" spinner.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { io, type Socket } from 'socket.io-client';
import { startTestServer, type TestServer } from '../helpers.ts';
import { SOCKET_OPTIONS } from '../../client/src/lib/socket.ts';
import {
  connectionStatus,
  INITIAL_LINK,
  linkReducer,
  UNREACHABLE_AFTER_FAILURES,
  type LinkEvent,
  type LinkState,
} from '../../client/src/lib/gameClient.ts';

const run = (events: LinkEvent[], from: LinkState = INITIAL_LINK) => events.reduce(linkReducer, from);

describe('connection status (useGameConnection link state)', () => {
  it('starts as connecting', () => {
    expect(connectionStatus(INITIAL_LINK, true)).toBe('connecting');
  });

  it('a first connection that keeps failing becomes unreachable (not an endless spinner)', () => {
    const errors = Array.from({ length: UNREACHABLE_AFTER_FAILURES }, () => ({ type: 'connect_error' }) as const);
    expect(connectionStatus(run(errors.slice(0, -1)), true)).toBe('connecting');
    expect(connectionStatus(run(errors), true)).toBe('unreachable');
  });

  it('an attempt that hangs (no error, no connect) becomes unreachable after the stall timeout', () => {
    expect(connectionStatus(run([{ type: 'stalled' }]), true)).toBe('unreachable');
  });

  it('connecting clears unreachable; a later drop shows reconnecting, then unreachable again', () => {
    let s = run([{ type: 'connect_error' }, { type: 'connect_error' }, { type: 'connect_error' }, { type: 'connect' }]);
    expect(connectionStatus(s, true)).toBe('online');
    s = run([{ type: 'disconnect' }], s);
    expect(connectionStatus(s, true)).toBe('reconnecting');
    s = run([{ type: 'connect_error' }, { type: 'connect_error' }, { type: 'connect_error' }], s);
    expect(connectionStatus(s, true)).toBe('unreachable');
  });

  it('Try again starts a fresh round of attempts', () => {
    const s = run([{ type: 'stalled' }, { type: 'retry' }]);
    expect(connectionStatus(s, true)).toBe('connecting');
    expect(s.failures).toBe(0);
  });

  it('a stall timer firing after the connection succeeded changes nothing', () => {
    expect(connectionStatus(run([{ type: 'connect' }, { type: 'stalled' }]), true)).toBe('online');
  });

  it('the browser being offline wins over everything else', () => {
    expect(connectionStatus(run([{ type: 'stalled' }]), false)).toBe('offline');
    expect(connectionStatus(run([{ type: 'connect' }]), false)).toBe('offline');
  });
});

describe('socket transport options', () => {
  let srv: TestServer;
  let proxy: http.Server;
  let proxyUrl = '';

  beforeAll(async () => {
    srv = await startTestServer();
    // An HTTP proxy that forwards plain requests but refuses WebSocket upgrades, like many
    // corporate proxies / TLS-inspecting antivirus products do.
    proxy = http.createServer((req, res) => {
      const upstream = http.request(
        { host: '127.0.0.1', port: srv.port, path: req.url, method: req.method, headers: req.headers },
        (r) => {
          res.writeHead(r.statusCode ?? 502, r.headers);
          r.pipe(res);
        },
      );
      upstream.on('error', () => res.destroy());
      req.pipe(upstream);
    });
    proxy.on('upgrade', (_req, socket) => socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'));
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', () => resolve()));
    proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    proxy.closeAllConnections();
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
    await srv.close();
  });

  it('starts with long-polling and only upgrades when the network allows it', () => {
    expect(SOCKET_OPTIONS.transports?.[0]).toBe('polling');
    expect(SOCKET_OPTIONS.transports).toContain('websocket');
  });

  it('connects through a proxy that blocks WebSocket upgrades (falls back to polling)', async () => {
    const socket: Socket = io(`${proxyUrl}/game`, { ...SOCKET_OPTIONS, forceNew: true, reconnection: false });
    try {
      const transport = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('did not connect through the proxy')), 8000);
        socket.once('connect', () => {
          clearTimeout(timer);
          resolve(socket.io.engine.transport.name);
        });
      });
      expect(transport).toBe('polling');
      // The connection stays usable on polling even though the upgrade is refused.
      await new Promise((r) => setTimeout(r, 300));
      expect(socket.connected).toBe(true);
    } finally {
      socket.close();
    }
  });
});
