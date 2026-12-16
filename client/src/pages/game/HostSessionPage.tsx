/**
 * Host control page — /host/session/:sessionId (signed in; session host only).
 *
 * Designed to be projected directly: the stage fills the screen and the presenter
 * controls sit in a separate, collapsible bar at the bottom. Everything renders from the
 * latest HostView pushed by the server; every control is a host:* socket event with an ack
 * (errors surface as toasts). host:attach is re-sent on every (re)connect.
 *
 * Sound: this page plays the game's music and effects (useGameAudio, on by default; Sound toggle +
 * volume in the presenter controls). Browsers allow audio only after a click / key press on the page
 * (Start game counts). In one browser only one Rally window plays at a time; turn sound on only on the
 * device connected to the room's speakers.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import type { HostView, RosterPlayer } from '../../../../shared/types.ts';
import { loginHref, useAuth } from '../../lib/auth.tsx';
import { isAckError, useGameConnection, type GameAck, type GameClientError, type HostAction, type OkAck } from '../../lib/gameClient.ts';
import { useGameTheme } from '../../lib/theme.tsx';
import { useGameAudio } from '../../audio/useGameAudio.ts';
import { ConnectionBanner, decorationsForPhase, QuestionImageReservedSpace, StageBackground } from '../../game-ui/index.ts';
import { Button, ConfirmDialog, copyText, ErrorState, IconArrowLeft, IconMonitor, PageLoader, useToast } from '../../ui/index.ts';
import { HostControlBar, hostPrimaryAction } from './components/HostControlBar.tsx';
import { LobbyRoster, RosterDialog } from './components/HostRoster.tsx';
import { StageScreen, StageTopBar, UnreachableScreen } from './components/StageScreen.tsx';
import { useDocumentTitle, useFullscreen, usePrimaryShortcut } from './components/hooks.ts';

const COLLAPSE_KEY = 'rally:hostControlsCollapsed';

type FatalError = { code: 'forbidden' | 'not_found' | 'unauthorized'; message: string };

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSE_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Height (px) of the element with this id while `active` (0 otherwise), kept up to date as it
 * resizes. Used for the sticky presenter bar (HostControlBar's `#host-controls`), which covers the
 * bottom of the stage: Large / Extra large question pictures give that height back
 * (QuestionImageReservedSpace) so the answer tiles stay above the bar.
 */
function useElementHeight(id: string, active: boolean): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const el = active ? document.getElementById(id) : null;
    if (!el) {
      setHeight(0);
      return;
    }
    const read = () => setHeight(Math.round(el.getBoundingClientRect().height));
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [id, active]);
  return height;
}

export default function HostSessionPage() {
  const { sessionId = '' } = useParams<{ sessionId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const fullscreen = useFullscreen();
  const { refresh: refreshAuth } = useAuth();
  const lobbyHeadingRef = useRef<HTMLHeadingElement>(null);

  const [fatal, setFatal] = useState<FatalError | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [pending, setPending] = useState<HostAction | null>(null);
  const [lockPending, setLockPending] = useState(false);
  const [kickTarget, setKickTarget] = useState<RosterPlayer | null>(null);
  const [confirm, setConfirm] = useState<'cancel' | 'finish' | null>(null);
  const [rosterOpen, setRosterOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(readCollapsed);

  const handleAttachResult = useCallback((res: GameAck<OkAck>) => {
    if (!isAckError(res)) {
      setAttachError(null);
      return;
    }
    if (res.code === 'forbidden' || res.code === 'not_found' || res.code === 'unauthorized') {
      // Signed out on the server (e.g. in another tab): let the app's auth state know, so
      // "Sign in" shows the sign-in form instead of bouncing straight back here.
      if (res.code === 'unauthorized') void refreshAuth();
      setFatal({ code: res.code, message: res.message });
    } else if (res.code !== 'offline') {
      // 'offline' needs no message: the connection banner shows it and attach re-runs on reconnect.
      setAttachError(res.message);
    }
  }, [refreshAuth]);

  const game = useGameConnection<HostView>({
    enabled: !!sessionId,
    onConnect: (emit) => {
      setAttaching(true);
      void emit.hostAttach(sessionId).then((res) => {
        setAttaching(false);
        handleAttachResult(res);
      });
    },
  });
  const view = game.view;
  // This page shows the game's look (chosen at launch), whatever this browser's preference is.
  useGameTheme(view?.theme);
  // Music + effects follow the game phase; everything stops when this page closes.
  const sound = useGameAudio({ view, clockOffsetMs: game.clockOffsetMs, role: 'host' });
  // The expanded presenter bar is sticky over the bottom of the stage (collapsed: a small corner pill).
  const controlBarHeight = useElementHeight('host-controls', !!view && !fatal && !collapsed);

  const retryAttach = useCallback(() => {
    setAttaching(true);
    void game.emit.hostAttach(sessionId).then((res) => {
      setAttaching(false);
      handleAttachResult(res);
    });
  }, [game.emit, sessionId, handleAttachResult]);

  useDocumentTitle(view ? `Host · ${view.quizTitle || 'Live game'} · Rally` : 'Host · Rally');

  const setCollapsedPersist = useCallback((next: boolean) => {
    setCollapsed(next);
    try {
      window.localStorage.setItem(COLLAPSE_KEY, next ? '1' : '0');
    } catch {
      /* ignore */
    }
  }, []);

  const showError = useCallback(
    (err: GameClientError, title: string) => {
      toast.error(err.message, { title });
    },
    [toast],
  );

  const runAction = useCallback(
    async (action: HostAction) => {
      if (pending) return;
      setPending(action);
      const res = await game.emit.hostAction(sessionId, action);
      setPending(null);
      if (isAckError(res)) showError(res, "That didn't work");
    },
    [game.emit, pending, sessionId, showError],
  );

  const primary = view ? hostPrimaryAction(view) : null;

  const runPrimary = useCallback(() => {
    if (!primary || primary.disabled) return;
    if (primary.to) {
      navigate(primary.to);
      return;
    }
    if (primary.action && game.status === 'online') void runAction(primary.action);
  }, [game.status, navigate, primary, runAction]);

  usePrimaryShortcut(view && !fatal ? runPrimary : null);

  const toggleLock = useCallback(
    async (locked: boolean) => {
      setLockPending(true);
      const res = await game.emit.hostLockJoin(sessionId, locked);
      setLockPending(false);
      if (isAckError(res)) showError(res, locked ? "Couldn't lock joining" : "Couldn't unlock joining");
      else toast.info(locked ? 'Joining locked — no new players can join' : 'Joining unlocked', { durationMs: 3000 });
    },
    [game.emit, sessionId, showError, toast],
  );

  const copyJoinLink = useCallback(async () => {
    if (!view) return;
    const ok = await copyText(view.joinUrl);
    if (ok) toast.success('Join link copied', { durationMs: 3000 });
    else toast.error(`Copy it manually: ${view.joinUrl}`, { title: "Couldn't copy the link" });
  }, [toast, view]);

  // Throw on failure so ConfirmDialog shows the message inline.
  const confirmKick = useCallback(async () => {
    if (!kickTarget) return;
    const res = await game.emit.hostKick(sessionId, kickTarget.playerId);
    if (isAckError(res)) throw new Error(res.message);
    toast.success(`${kickTarget.nickname} was removed`, { durationMs: 3000 });
  }, [game.emit, kickTarget, sessionId, toast]);

  const confirmPhaseAction = useCallback(async () => {
    if (!confirm) return;
    const res = await game.emit.hostAction(sessionId, confirm);
    if (isAckError(res)) throw new Error(res.message);
  }, [confirm, game.emit, sessionId]);

  // Drop a stale kick confirmation if that player already left the roster.
  useEffect(() => {
    if (kickTarget && view && !view.roster.some((p) => p.playerId === kickTarget.playerId)) setKickTarget(null);
  }, [kickTarget, view]);

  // ---------------------------------------------------------------- fatal / loading

  if (fatal) {
    const signIn = loginHref(location.pathname, { reauth: true });
    return (
      <StageBackground as="main" id="main" className="grid place-items-center p-6">
        <ErrorState
          className="w-full max-w-lg"
          title={fatal.code === 'forbidden' ? "You're not the host of this game" : fatal.code === 'unauthorized' ? 'Please sign in again' : 'Game not found'}
          message={
            fatal.code === 'forbidden'
              ? 'Only the person who started this game can control it. You can still watch it on the projector view.'
              : fatal.code === 'unauthorized'
                ? 'Your session has expired. Sign in to keep hosting.'
                : 'This game does not exist. It may have been removed, or the link is wrong.'
          }
          actions={
            <>
              {fatal.code === 'unauthorized' ? (
                <Button to={signIn} variant="primary">
                  Sign in
                </Button>
              ) : null}
              {fatal.code === 'forbidden' ? (
                <Button to={`/display/${encodeURIComponent(sessionId)}`} icon={<IconMonitor size={18} />}>
                  Open projector view
                </Button>
              ) : null}
              <Button to="/dashboard" variant={fatal.code === 'unauthorized' ? 'secondary' : 'primary'} icon={<IconArrowLeft size={18} />}>
                My quizzes
              </Button>
            </>
          }
        />
      </StageBackground>
    );
  }

  if (!view) {
    if (attachError) {
      return (
        <StageBackground as="main" id="main" className="grid place-items-center p-6">
          <ErrorState
            className="w-full max-w-lg"
            title="Couldn't connect to your game"
            message={attachError}
            onRetry={retryAttach}
            retrying={attaching}
            actions={
              <Button to="/dashboard" variant="ghost" icon={<IconArrowLeft size={18} />}>
                My quizzes
              </Button>
            }
          />
        </StageBackground>
      );
    }
    if (game.status === 'unreachable') {
      return (
        <UnreachableScreen
          onRetry={game.retry}
          actions={
            <Button to="/dashboard" variant="ghost" icon={<IconArrowLeft size={18} />}>
              My quizzes
            </Button>
          }
        />
      );
    }
    return (
      <>
        <PageLoader tone="stage" label="Connecting to your game…" />
        <ConnectionBanner status={game.status} onRetry={game.retry} />
      </>
    );
  }

  // ---------------------------------------------------------------- live

  const offline = game.status !== 'online';
  const terminal = view.phase === 'FINISHED' || view.phase === 'CANCELLED';
  const resultsLink = `/results/${encodeURIComponent(view.sessionId)}`;

  return (
    <StageBackground decorations={decorationsForPhase(view.phase)} className="flex flex-col">
      <StageTopBar view={view} />
      <main
        id="main"
        tabIndex={-1}
        data-shortcut-scope=""
        className="relative flex flex-1 flex-col px-[clamp(1rem,3vw,3rem)] pb-[clamp(1rem,3vh,2.5rem)] pt-[clamp(0.75rem,2vh,1.75rem)] outline-none"
      >
        <QuestionImageReservedSpace value={controlBarHeight}>
          <StageScreen
            view={view}
            clockOffsetMs={game.clockOffsetMs}
            lobbyExtra={
              <LobbyRoster roster={view.roster} locked={view.joinLocked} onKick={setKickTarget} disabled={offline} headingRef={lobbyHeadingRef} />
            }
            pausedActions={
              <Button variant="primary" size="xl" onClick={() => void runAction('resume')} loading={pending === 'resume'} disabled={offline}>
                Resume game
              </Button>
            }
            endActions={
              <>
                <Button to={resultsLink} variant="primary" size="lg">
                  View full results
                </Button>
                <Button to="/dashboard" variant="secondary" size="lg" icon={<IconArrowLeft size={18} />}>
                  My quizzes
                </Button>
              </>
            }
          />
        </QuestionImageReservedSpace>
        {attachError ? (
          <div className="mx-auto mt-4 w-full max-w-3xl">
            <ErrorState variant="inline" title="Sync problem" message={attachError} onRetry={retryAttach} retrying={attaching} retryLabel="Resync" />
          </div>
        ) : null}
      </main>

      <HostControlBar
        view={view}
        status={game.status}
        primary={primary}
        pending={pending}
        onAction={(a) => void runAction(a)}
        onPrimary={runPrimary}
        onRequestEndGame={() => setConfirm('cancel')}
        onRequestFinishEarly={() => setConfirm('finish')}
        onToggleLock={(locked) => void toggleLock(locked)}
        lockPending={lockPending}
        onOpenRoster={() => setRosterOpen(true)}
        onCopyJoinLink={() => void copyJoinLink()}
        collapsed={collapsed}
        onCollapsedChange={setCollapsedPersist}
        fullscreen={fullscreen}
        sound={sound}
      />

      <ConnectionBanner
        status={game.status}
        onRetry={game.retry}
        message={game.status === 'reconnecting' ? 'Reconnecting… the game keeps running on the server.' : undefined}
      />

      <RosterDialog
        open={rosterOpen}
        onClose={() => setRosterOpen(false)}
        roster={view.roster}
        phase={view.phase}
        showAnswered={view.phase === 'QUESTION_OPEN' || (view.phase === 'PAUSED' && view.pausedFrom === 'QUESTION_OPEN')}
        onKick={setKickTarget}
        disabled={offline || terminal}
      />

      <ConfirmDialog
        open={kickTarget !== null}
        title={kickTarget ? `Remove ${kickTarget.nickname}?` : 'Remove player?'}
        message="They'll be disconnected and can't rejoin with this nickname."
        confirmLabel="Remove player"
        tone="danger"
        onConfirm={confirmKick}
        onClose={() => setKickTarget(null)}
        returnFocusRef={lobbyHeadingRef}
      />

      <ConfirmDialog
        open={confirm === 'cancel'}
        title="End this game for everyone?"
        message="Players will see that the game has ended. Scores so far are kept in the results. This can't be undone."
        confirmLabel="End game"
        tone="danger"
        onConfirm={confirmPhaseAction}
        onClose={() => setConfirm(null)}
      />

      <ConfirmDialog
        open={confirm === 'finish'}
        title="End early and show the podium?"
        message={`You're on question ${view.questionIndex + 1} of ${view.totalQuestions}. The remaining questions will be skipped.`}
        confirmLabel="Show podium"
        tone="primary"
        onConfirm={confirmPhaseAction}
        onClose={() => setConfirm(null)}
      />
    </StageBackground>
  );
}
