/**
 * ConnectionBanner + useConnectionStatus — tell people when the live link drops.
 *   const status = useConnectionStatus(socket);
 *   <ConnectionBanner status={status} onRetry={() => socket.connect()} />
 * The banner keeps an (empty) live region mounted while online so changes are announced.
 */
import { useEffect, useReducer, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { cx } from '../ui/cx.ts';
import { Spinner } from '../ui/Spinner.tsx';
import { IconRefresh, IconWifiOff } from '../ui/icons.tsx';
import { connectionStatus, INITIAL_LINK, linkReducer, UNREACHABLE_AFTER_MS } from '../lib/gameClient.ts';

/** 'unreachable' = still no connection after repeated attempts (shown even while first connecting). */
export type ConnectionStatus = 'online' | 'connecting' | 'reconnecting' | 'unreachable' | 'offline';

/** Browser online/offline flag (navigator.onLine + events). */
export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

/**
 * Derive a ConnectionStatus from a socket.io client socket and the browser's online flag.
 * null socket → 'connecting'. Repeated failures (or ~10 s without a connection) → 'unreachable'.
 */
export function useConnectionStatus(socket: Socket | null): ConnectionStatus {
  const online = useOnlineStatus();
  const [link, dispatch] = useReducer(linkReducer, socket?.connected ? { ...INITIAL_LINK, phase: 'connected' as const } : INITIAL_LINK);

  useEffect(() => {
    dispatch({ type: socket?.connected ? 'connect' : 'start' });
    if (!socket) return;
    let timer: number | undefined;
    const arm = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => dispatch({ type: 'stalled' }), UNREACHABLE_AFTER_MS);
    };
    if (!socket.connected) arm();
    const onConnect = () => {
      window.clearTimeout(timer);
      dispatch({ type: 'connect' });
    };
    const onDisconnect = () => {
      dispatch({ type: 'disconnect' });
      arm();
    };
    const onConnectError = () => dispatch({ type: 'connect_error' });
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onConnectError);
    return () => {
      window.clearTimeout(timer);
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onConnectError);
    };
  }, [socket]);

  return connectionStatus(link, online);
}

export interface ConnectionBannerProps {
  status: ConnectionStatus;
  /** Shows a "Try again" button when offline/reconnecting. */
  onRetry?: () => void;
  /** Override the default message. */
  message?: string;
  /** 'top' pins it to the top of the viewport (default); 'inline' renders in flow. */
  position?: 'top' | 'inline';
  /**
   * Hide the banner for the initial 'connecting' state (default true: only show after a drop).
   * 'unreachable' is always shown, so a first connection that keeps failing never spins silently.
   */
  hideWhileConnecting?: boolean;
  className?: string;
}

const DEFAULT_MESSAGE: Record<Exclude<ConnectionStatus, 'online'>, string> = {
  connecting: 'Connecting…',
  reconnecting: 'Reconnecting… your answers and score are safe.',
  unreachable: "Can't reach the game server. Check your Wi-Fi or network — we'll keep trying.",
  offline: "You're offline. We'll reconnect as soon as your connection is back.",
};

export function ConnectionBanner({
  status,
  onRetry,
  message,
  position = 'top',
  hideWhileConnecting = true,
  className,
}: ConnectionBannerProps) {
  const visible = status !== 'online' && !(status === 'connecting' && hideWhileConnecting);
  const alarm = status === 'offline' || status === 'unreachable';
  return (
    <div
      role="status"
      aria-live="polite"
      className={cx(position === 'top' && 'pointer-events-none fixed inset-x-0 top-0 z-50 flex justify-center p-3', className)}
    >
      {visible ? (
        <div
          className={cx(
            'pointer-events-auto flex w-full max-w-xl items-center gap-3 rounded-2xl px-4 py-3 shadow-pop motion-safe:animate-slide-up',
            alarm ? 'bg-bad text-white' : 'bg-flare text-ink',
          )}
        >
          {alarm ? <IconWifiOff size={22} className="shrink-0" /> : <Spinner size={20} />}
          <p className="min-w-0 flex-1 text-[0.9375rem] font-semibold">{message ?? DEFAULT_MESSAGE[status as Exclude<ConnectionStatus, 'online'>]}</p>
          {onRetry ? (
            <button
              type="button"
              onClick={onRetry}
              className={cx(
                'inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-lg border-2 px-3 text-sm font-bold',
                alarm ? 'border-white/70 hover:bg-white/10' : 'border-ink hover:bg-ink/10',
              )}
            >
              <IconRefresh size={16} /> Try again
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
