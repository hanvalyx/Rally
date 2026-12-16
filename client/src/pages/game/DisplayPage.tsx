/**
 * Projector view — /display/:sessionId (no sign-in; the session UUID is the capability).
 *
 * Same stage visuals as the host page, without any controls. display:attach is re-sent on
 * every (re)connect. Correct answers only appear once the server sends REVEAL (the server
 * never includes them earlier). A Full screen toggle is offered; the button hides itself
 * after a few seconds without mouse movement so it doesn't distract on the big screen.
 *
 * Sound: off by default here (the host page normally plays it). "Play sound on this screen" turns the
 * game's music and effects on for this tab, e.g. when this computer drives the room's speakers; in the
 * same browser the window that turned sound on most recently plays and the others go quiet. The sound
 * controls hide with the Full screen button; a "Click to enable sound" chip stays until audio unlocks.
 */
import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router';
import type { DisplayView } from '../../../../shared/types.ts';
import { isAckError, useGameConnection, type GameAck, type OkAck } from '../../lib/gameClient.ts';
import { useGameTheme } from '../../lib/theme.tsx';
import { SoundControls } from '../../audio/SoundControls.tsx';
import { useGameAudio } from '../../audio/useGameAudio.ts';
import { ConnectionBanner, decorationsForPhase, StageBackground } from '../../game-ui/index.ts';
import { Button, cx, ErrorState, PageLoader } from '../../ui/index.ts';
import { StageScreen, StageTopBar, UnreachableScreen } from './components/StageScreen.tsx';
import { useDocumentTitle, useFullscreen } from './components/hooks.ts';
import { IconFullscreen, IconFullscreenExit } from './components/icons.tsx';

/** True while the pointer moved / a key was pressed within the last `idleMs`. */
function useRecentActivity(idleMs = 3000): boolean {
  const [active, setActive] = useState(true);
  useEffect(() => {
    let timer = window.setTimeout(() => setActive(false), idleMs);
    const wake = () => {
      setActive(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setActive(false), idleMs);
    };
    window.addEventListener('pointermove', wake);
    window.addEventListener('pointerdown', wake);
    window.addEventListener('keydown', wake);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointermove', wake);
      window.removeEventListener('pointerdown', wake);
      window.removeEventListener('keydown', wake);
    };
  }, [idleMs]);
  return active;
}

export default function DisplayPage() {
  const { sessionId = '' } = useParams<{ sessionId: string }>();
  const fullscreen = useFullscreen();
  const recentActivity = useRecentActivity();
  const [notFound, setNotFound] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [fsFocused, setFsFocused] = useState(false);
  const [soundFocused, setSoundFocused] = useState(false);

  const handleAttach = useCallback((res: GameAck<OkAck>) => {
    setAttaching(false);
    if (!isAckError(res)) {
      setAttachError(null);
      return;
    }
    if (res.code === 'not_found' || res.code === 'invalid') setNotFound(true);
    else if (res.code !== 'offline') setAttachError(res.message);
  }, []);

  const game = useGameConnection<DisplayView>({
    enabled: !!sessionId,
    onConnect: (emit) => {
      setAttaching(true);
      void emit.displayAttach(sessionId).then(handleAttach);
    },
  });
  const view = game.view;
  // The projector shows the game's look (chosen by the host at launch), not this browser's preference.
  useGameTheme(view?.theme);
  // Opt-in sound for this screen (off by default; the host page normally plays it).
  const sound = useGameAudio({ view, clockOffsetMs: game.clockOffsetMs, role: 'display' });

  const retryAttach = useCallback(() => {
    setAttaching(true);
    void game.emit.displayAttach(sessionId).then(handleAttach);
  }, [game.emit, handleAttach, sessionId]);

  useDocumentTitle(view ? `${view.quizTitle || 'Live game'} · Rally` : 'Projector · Rally');

  if (notFound) {
    return (
      <StageBackground as="main" id="main" className="grid place-items-center p-6">
        <ErrorState
          className="w-full max-w-lg"
          title="Game not found"
          message="Check the projector link. It should look like /display/ followed by a long code."
          actions={
            <Button to="/" variant="secondary">
              Go to Rally home
            </Button>
          }
        />
      </StageBackground>
    );
  }

  if (!view) {
    if (attachError) {
      return (
        <StageBackground as="main" id="main" className="grid place-items-center p-6">
          <ErrorState className="w-full max-w-lg" title="Couldn't load the game" message={attachError} onRetry={retryAttach} retrying={attaching} />
        </StageBackground>
      );
    }
    if (game.status === 'unreachable') return <UnreachableScreen onRetry={game.retry} />;
    return (
      <>
        <PageLoader tone="stage" label="Connecting to the game…" />
        <ConnectionBanner status={game.status} onRetry={game.retry} />
      </>
    );
  }

  const showFsButton = fullscreen.supported && (recentActivity || fsFocused || !fullscreen.active);
  const showSound = recentActivity || soundFocused || !fullscreen.active;

  return (
    <StageBackground
      decorations={decorationsForPhase(view.phase)}
      className={cx('flex flex-col', fullscreen.active && !recentActivity && 'cursor-none')}
    >
      <StageTopBar
        view={view}
        right={
          <>
            {sound.supported ? (
              <div onFocus={() => setSoundFocused(true)} onBlur={() => setSoundFocused(false)}>
                <SoundControls audio={sound} variant="display" dimmed={!showSound} />
              </div>
            ) : null}
            {fullscreen.supported ? (
              <Button
                size="sm"
                variant="ghost"
                icon={fullscreen.active ? <IconFullscreenExit size={18} /> : <IconFullscreen size={18} />}
                onClick={fullscreen.toggle}
                onFocus={() => setFsFocused(true)}
                onBlur={() => setFsFocused(false)}
                className={cx('transition-opacity duration-300', showFsButton ? 'opacity-100' : 'opacity-0')}
              >
                {fullscreen.active ? 'Exit full screen' : 'Full screen'}
              </Button>
            ) : null}
          </>
        }
      />
      <main id="main" tabIndex={-1} className="relative flex flex-1 flex-col px-[clamp(1rem,3vw,3rem)] pb-[clamp(1rem,3vh,2.5rem)] pt-[clamp(0.75rem,2vh,1.75rem)] outline-none">
        <StageScreen
          view={view}
          clockOffsetMs={game.clockOffsetMs}
          lobbyExtra={
            <p className="text-center text-[clamp(1.1rem,0.9rem+0.6vw,1.75rem)] font-semibold text-stage-200">
              Waiting for the host to start the game…
            </p>
          }
        />
        {attachError ? (
          <div className="mx-auto mt-4 w-full max-w-3xl">
            <ErrorState variant="inline" title="Sync problem" message={attachError} onRetry={retryAttach} retrying={attaching} retryLabel="Resync" />
          </div>
        ) : null}
      </main>
      <ConnectionBanner status={game.status} onRetry={game.retry} message={game.status === 'reconnecting' ? 'Reconnecting to the game…' : undefined} />
    </StageBackground>
  );
}
