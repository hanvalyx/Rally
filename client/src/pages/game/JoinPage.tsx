/**
 * Player page — /join and /join/:pin (no account; mobile-first, one-handed).
 *
 * Flow:  PIN → GET /api/join/:pin → nickname → player:join → play (render from PlayerView)
 *
 * Reconnect/resume: credentials are stored per session (see playerStorage.ts). On load,
 * and on every socket (re)connect, stored credentials for this PIN are resumed with
 * player:resume. Credentials are cleared when the server says the player is gone
 * (kicked, invalid token, game not found / ended).
 *
 * Answers: each attempt gets a fresh submissionId. If the socket drops before the ack,
 * the SAME submissionId is resent after resume (the server is idempotent), so a flaky
 * connection can never double-submit or lose an answer that made it in time.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router';
import { DEFAULT_CAST } from '../../../../shared/cast.ts';
import type { CastMemberView, JoinLookup, PlayerView, ThemeName } from '../../../../shared/types.ts';
import { pinSchema } from '../../../../shared/validation.ts';
import { ApiError, apiGet, errorMessage } from '../../lib/api.ts';
import { isAckError, newClientId, useGameConnection, type GameClientError } from '../../lib/gameClient.ts';
import { useGameTheme, useTheme } from '../../lib/theme.tsx';
import { ConnectionBanner, decorationsForPhase, outcomeSummary, PlayerStatusBar, StageBackground } from '../../game-ui/index.ts';
import { Button, formatNumber, formatOrdinal, IconRefresh, Spinner } from '../../ui/index.ts';
import {
  AnswerScreen,
  CancelledScreen,
  CenteredMessage,
  CountdownScreen,
  FinishedScreen,
  KickedScreen,
  LeaderboardScreen,
  LobbyScreen,
  LockedInScreen,
  PausedScreen,
  RevealScreen,
  revealKind,
  TimesUpScreen,
} from './components/PlayerScreens.tsx';
import { JoinCastStage, JoinHeader, JoinProblemScreen, NicknameForm, PinEntryForm, type JoinProblem } from './components/JoinForms.tsx';
import { useDocumentTitle } from './components/hooks.ts';
import {
  clearPlayer,
  loadPendingAnswer,
  loadPlayerForPin,
  savePendingAnswer,
  savePlayer,
  type PendingAnswer,
  type StoredPlayer,
} from './playerStorage.ts';

// ---------------------------------------------------------------------------
// Route entry: /join (PIN form) or /join/:pin (game)
// ---------------------------------------------------------------------------

export default function JoinPage() {
  const { pin: rawPin } = useParams<{ pin?: string }>();
  const parsed = rawPin ? pinSchema.safeParse(rawPin) : null;
  if (parsed && parsed.success) return <JoinFlow key={parsed.data} pin={parsed.data} />;
  return <PinEntryPage key={rawPin ?? ''} rawPin={rawPin} />;
}

function PinEntryPage({ rawPin }: { rawPin?: string }) {
  const navigate = useNavigate();
  useDocumentTitle('Join a game · Rally');
  // Christmas: the cast greets players. Without a PIN the host is unknown → the default cartoon duo.
  const castScene = useTheme().theme === 'christmas';
  const form = (
    <PinEntryForm
      initialPin={rawPin ? rawPin.replace(/\D/g, '').slice(0, 6) : ''}
      initialError={rawPin ? "That PIN doesn't look right — it has 6 digits." : null}
      onSubmit={(pin) => navigate(`/join/${pin}`)}
    />
  );
  return (
    <StageBackground className="flex flex-col">
      <JoinHeader />
      <main id="main" className={joinMainClass(castScene, 'max-w-md')}>
        {castScene ? <JoinCastStage cast={DEFAULT_CAST}>{form}</JoinCastStage> : form}
      </main>
    </StageBackground>
  );
}

// ---------------------------------------------------------------------------
// Game flow for one PIN
// ---------------------------------------------------------------------------

type Stage =
  | { kind: 'lookup' }
  | { kind: 'problem'; reason: JoinProblem; message?: string }
  | { kind: 'nickname'; lookup: JoinLookup }
  | { kind: 'resuming'; player: StoredPlayer; error?: string }
  | { kind: 'playing'; player: StoredPlayer }
  | { kind: 'kicked'; message: string }
  | { kind: 'ended'; message: string };

interface Submission extends PendingAnswer {
  status: 'sending' | 'queued' | 'acked' | 'rejected';
  code?: GameClientError['code'];
  message?: string;
}

/** `<main>` width for the join screens: wider when the Christmas cast stands beside the form. */
function joinMainClass(castScene: boolean, plainWidth: 'max-w-md' | 'max-w-xl'): string {
  return `mx-auto flex w-full ${castScene ? 'max-w-5xl' : plainWidth} flex-1 flex-col`;
}

/** The host's cast from a PIN lookup (null if the server sent none). */
function castOf(lookup: JoinLookup): CastMemberView[] | null {
  return Array.isArray(lookup.cast) && lookup.cast.length > 0 ? lookup.cast : null;
}

/** Answer errors that mean "keep it and send again after resume". */
const RETRY_LATER: ReadonlySet<GameClientError['code']> = new Set(['offline', 'timeout', 'unauthorized']);

function JoinFlow({ pin }: { pin: string }) {
  const [stage, setStageState] = useState<Stage>({ kind: 'lookup' });
  const [lookupNonce, setLookupNonce] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [submission, setSubmissionState] = useState<Submission | null>(null);
  const [announcement, setAnnouncement] = useState('');
  /** The game's theme as last seen (lookup, then views), kept for the kicked / ended screens. */
  const [gameTheme, setGameTheme] = useState<ThemeName | null>(null);
  /** The host's Christmas cast from the PIN lookup (shown around the nickname form and in the lobby). */
  const [hostCast, setHostCast] = useState<CastMemberView[] | null>(null);

  // Refs mirror state for socket callbacks (which outlive renders).
  const stageRef = useRef<Stage>(stage);
  const submissionRef = useRef<Submission | null>(null);
  const boundRef = useRef(false); // this socket is joined/resumed as the player
  const resumingRef = useRef(false);

  const setStage = useCallback((next: Stage) => {
    stageRef.current = next;
    setStageState(next);
  }, []);
  const setSubmission = useCallback((next: Submission | null) => {
    submissionRef.current = next;
    setSubmissionState(next);
  }, []);

  const resumeRef = useRef<(player: StoredPlayer) => Promise<void>>(async () => undefined);

  const game = useGameConnection<PlayerView>({
    enabled: true,
    onConnect: () => {
      boundRef.current = false;
      const s = stageRef.current;
      if (s.kind === 'resuming' || s.kind === 'playing') void resumeRef.current(s.player);
    },
    onKicked: (message) => {
      const s = stageRef.current;
      if (s.kind === 'resuming' || s.kind === 'playing') clearPlayer(pin, s.player.sessionId);
      boundRef.current = false;
      setStage({ kind: 'kicked', message });
    },
  });
  const { emit } = game;
  const online = game.status === 'online';
  const view = stage.kind === 'playing' ? game.view : null;

  // Show the game's look (chosen by the host): from the PIN lookup before joining, then from the
  // live view. Without either (still looking up, unknown PIN) the viewer's own theme applies.
  const viewTheme = view?.theme ?? null;
  useEffect(() => {
    if (viewTheme) setGameTheme(viewTheme);
  }, [viewTheme]);
  useGameTheme(viewTheme ?? gameTheme);
  const { theme } = useTheme();

  // ---------------------------------------------------------------- lookup

  useEffect(() => {
    let cancelled = false;
    setStage({ kind: 'lookup' });
    void (async () => {
      const stored = loadPlayerForPin(pin);
      let lookup: JoinLookup | null = null;
      let problem: { reason: JoinProblem; message?: string } | null = null;
      try {
        lookup = await apiGet<JoinLookup>(`/api/join/${encodeURIComponent(pin)}`);
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) problem = { reason: 'not_found' };
        else if (err instanceof ApiError && err.status === 429) problem = { reason: 'error', message: 'Too many attempts — wait a minute, then try again.' };
        else problem = { reason: 'error', message: errorMessage(err) };
      }
      if (cancelled) return;
      if (lookup) {
        setGameTheme(lookup.theme);
        setHostCast(castOf(lookup));
      }

      if (stored) {
        if (lookup && lookup.sessionId !== stored.sessionId) {
          // These credentials belong to an older game that used the same PIN.
          clearPlayer(pin, stored.sessionId);
        } else {
          // Same game (or the PIN was released because it finished): resume to get the latest view.
          setStage({ kind: 'resuming', player: stored });
          return;
        }
      }
      if (lookup) {
        if (lookup.joinable) setStage({ kind: 'nickname', lookup });
        else setStage({ kind: 'problem', reason: lookup.reason === 'ended' ? 'ended' : 'locked' });
      } else {
        setStage({ kind: 'problem', ...(problem ?? { reason: 'error' }) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pin, lookupNonce, setStage]);

  // ---------------------------------------------------------------- answers

  const sendAnswer = useCallback(
    async (player: StoredPlayer, pending: PendingAnswer) => {
      savePendingAnswer(player.sessionId, pending);
      if (!boundRef.current) {
        // Not (re)bound yet: resume will flush it.
        setSubmission({ ...pending, status: 'queued' });
        return;
      }
      setSubmission({ ...pending, status: 'sending' });
      const res = await emit.playerAnswer({ sessionId: player.sessionId, ...pending });
      if (submissionRef.current?.submissionId !== pending.submissionId) return; // superseded

      if (!isAckError(res)) {
        savePendingAnswer(player.sessionId, null);
        setSubmission({ ...pending, optionIds: res.optionIds, status: 'acked' });
        setAnnouncement('Answer locked in.');
        return;
      }
      if (RETRY_LATER.has(res.code)) {
        setSubmission({ ...pending, status: 'queued' });
        if (res.code === 'unauthorized') {
          boundRef.current = false;
          void resumeRef.current(player);
        } else if (res.code === 'timeout') {
          // Still connected but no ack: retry once with the same id (idempotent).
          window.setTimeout(() => {
            if (submissionRef.current?.submissionId === pending.submissionId && submissionRef.current.status === 'queued' && boundRef.current) {
              void sendAnswerRef.current(player, pending);
            }
          }, 1500);
        }
        return;
      }
      savePendingAnswer(player.sessionId, null);
      if (res.code === 'already_answered') {
        setSubmission({ ...pending, status: 'acked', message: 'You had already answered this one — your first answer counts.' });
        return;
      }
      if (res.code === 'kicked') return; // the 'kicked' event switches the screen
      const message =
        res.code === 'too_late'
          ? "Too late — time ran out before your answer arrived."
          : res.code === 'rate_limited'
            ? 'Easy there! Wait a second and tap again.'
            : res.message;
      setSubmission({ ...pending, status: 'rejected', code: res.code, message });
      setAnnouncement(message);
    },
    [emit, setSubmission],
  );
  const sendAnswerRef = useRef(sendAnswer);
  useLayoutEffect(() => {
    sendAnswerRef.current = sendAnswer;
  });

  /** After a resume: resend an unacknowledged answer with its original submissionId. */
  const flushPending = useCallback(
    (player: StoredPlayer) => {
      const current = submissionRef.current;
      const pending: PendingAnswer | null =
        current && (current.status === 'queued' || current.status === 'sending')
          ? { questionIndex: current.questionIndex, optionIds: current.optionIds, submissionId: current.submissionId }
          : loadPendingAnswer(player.sessionId);
      if (pending) void sendAnswer(player, pending);
    },
    [sendAnswer],
  );

  // ---------------------------------------------------------------- resume

  const resume = useCallback(
    async (player: StoredPlayer) => {
      if (resumingRef.current) return;
      resumingRef.current = true;
      const res = await emit.playerResume({ sessionId: player.sessionId, playerId: player.playerId, reconnectToken: player.reconnectToken });
      resumingRef.current = false;
      const s = stageRef.current;
      if ((s.kind !== 'resuming' && s.kind !== 'playing') || s.player.playerId !== player.playerId) return;

      if (!isAckError(res)) {
        boundRef.current = true;
        setStage({ kind: 'playing', player });
        flushPending(player);
        return;
      }
      switch (res.code) {
        case 'kicked':
          clearPlayer(pin, player.sessionId);
          setStage({ kind: 'kicked', message: res.message });
          return;
        case 'session_ended':
          clearPlayer(pin, player.sessionId);
          setStage({ kind: 'ended', message: res.message });
          return;
        case 'not_found':
        case 'unauthorized':
        case 'invalid':
          // The stored spot is gone: start over with a fresh join for this PIN.
          clearPlayer(pin, player.sessionId);
          game.clearState();
          setSubmission(null);
          setNotice('Your spot in this game has expired. Pick a nickname to join again.');
          setLookupNonce((n) => n + 1);
          return;
        default:
          // offline / timeout / rate limited: keep the credentials. A reconnect retries
          // automatically; if the socket stayed up (timeout), retry shortly while playing.
          if (s.kind === 'resuming') setStage({ ...s, error: res.message });
          else if (res.code !== 'offline') {
            window.setTimeout(() => {
              const now = stageRef.current;
              if (now.kind === 'playing' && now.player.playerId === player.playerId && !boundRef.current) void resumeRef.current(player);
            }, 2000);
          }
      }
    },
    // game.clearState is stable
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [emit, flushPending, pin, setStage, setSubmission],
  );
  useLayoutEffect(() => {
    resumeRef.current = resume;
  });

  // Entering 'resuming' while already connected (onConnect fired earlier).
  useEffect(() => {
    if (stage.kind === 'resuming' && !stage.error && online) void resume(stage.player);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage.kind, online]);

  // ---------------------------------------------------------------- join

  // One joinId per nickname attempt: retrying the same nickname (automatically after a lost ack,
  // or by tapping Join again) replays the same player on the server instead of hitting a
  // "nickname taken" error caused by our own first attempt.
  const joinAttemptRef = useRef<{ nickname: string; joinId: string } | null>(null);

  const join = useCallback(
    async (nickname: string) => {
      setJoining(true);
      setFieldError(null);
      setFormError(null);
      let attempt = joinAttemptRef.current;
      if (!attempt || attempt.nickname !== nickname) {
        attempt = { nickname, joinId: newClientId() };
        joinAttemptRef.current = attempt;
      }
      let res = await emit.playerJoin({ pin, nickname, joinId: attempt.joinId });
      if (isAckError(res) && res.code === 'timeout') res = await emit.playerJoin({ pin, nickname, joinId: attempt.joinId });
      setJoining(false);
      if (!isAckError(res)) {
        joinAttemptRef.current = null;
        const player: StoredPlayer = { sessionId: res.sessionId, playerId: res.playerId, reconnectToken: res.reconnectToken, nickname };
        savePlayer(pin, player);
        boundRef.current = true;
        setNotice(null);
        setStage({ kind: 'playing', player });
        return;
      }
      switch (res.code) {
        case 'nickname_taken':
        case 'invalid':
          setFieldError(res.message);
          return;
        case 'join_locked':
          setStage({ kind: 'problem', reason: 'locked', message: res.message });
          return;
        case 'session_ended':
          setStage({ kind: 'problem', reason: 'ended', message: res.message });
          return;
        case 'not_found':
          setStage({ kind: 'problem', reason: 'not_found' });
          return;
        default:
          setFormError(res.code === 'offline' ? 'Not connected yet — check your connection and try again.' : res.message);
      }
    },
    [emit, pin, setStage],
  );

  // ---------------------------------------------------------------- per-question state

  const questionIndex = view?.questionIndex ?? -1;
  useEffect(() => {
    // New question: forget the previous selection/submission (and any stale pending answer).
    const current = submissionRef.current;
    if (current && current.questionIndex !== questionIndex) setSubmission(null);
    setSelection((sel) => (sel.length ? [] : sel));
    if (stage.kind === 'playing') {
      const pending = loadPendingAnswer(stage.player.sessionId);
      if (pending && pending.questionIndex < questionIndex) savePendingAnswer(stage.player.sessionId, null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [questionIndex]);

  // Screen-reader announcements for phase results.
  const phaseKey = view ? `${view.phase}:${view.questionIndex}` : '';
  useEffect(() => {
    if (!view) return;
    // A rejection like "The game is paused" only applies to the phase it happened in.
    const cur = submissionRef.current;
    if (cur?.status === 'rejected' && cur.code !== 'too_late') setSubmission(null);
    switch (view.phase) {
      case 'QUESTION_OPEN':
        if (!view.myAnswer) setAnnouncement(`Question ${view.questionIndex + 1} is open. Choose your answer.`);
        break;
      case 'REVEAL': {
        const kind = revealKind(view);
        const pts = formatNumber(view.result?.pointsAwarded ?? 0);
        if (kind === 'correct') setAnnouncement(`Correct! You earned ${pts} points.`);
        else if (kind === 'partial' && view.result) {
          const { detail } = outcomeSummary(view.result);
          setAnnouncement(`Partly right${detail ? `: ${detail}` : ''}. You earned ${pts} points.`);
        } else if (kind === 'incorrect') setAnnouncement('Not quite. No points this time.');
        else if (kind === 'none') setAnnouncement('No answer this time.');
        else if (kind === 'poll') setAnnouncement('Thanks for voting!');
        break;
      }
      case 'LEADERBOARD':
        // With 0 points everyone ties for 1st, which is not worth announcing as a placing.
        if (view.me.rank !== null && view.me.score > 0) setAnnouncement(`You're ${formatOrdinal(view.me.rank)} with ${formatNumber(view.me.score)} points.`);
        else setAnnouncement('Leaderboard. You have 0 points so far.');
        break;
      case 'FINISHED':
        setAnnouncement(
          view.me.rank !== null && view.me.score > 0
            ? `Game over. You finished ${formatOrdinal(view.me.rank)} with ${formatNumber(view.me.score)} points.`
            : 'Game over. Thanks for playing!',
        );
        break;
      case 'PAUSED':
        setAnnouncement('The host paused the game.');
        break;
      case 'CANCELLED':
        setAnnouncement('The host ended the game.');
        break;
      default:
        break;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phaseKey]);

  useWakeLock(stage.kind === 'playing' && !!view && view.phase !== 'FINISHED' && view.phase !== 'CANCELLED');
  useDocumentTitle(view ? `${view.quizTitle} · Rally` : 'Join a game · Rally');

  // ---------------------------------------------------------------- render

  let content: ReactNode;
  let showStatusBar = false;
  const festive = theme === 'christmas';

  switch (stage.kind) {
    case 'lookup':
      content = <CenteredMessage icon={<Spinner size={44} />} iconTone="muted" title="Finding your game…" />;
      break;
    case 'problem':
      content = (
        <JoinProblemScreen
          reason={stage.reason}
          message={stage.message}
          pin={pin}
          onRetry={() => setLookupNonce((n) => n + 1)}
        />
      );
      break;
    case 'nickname':
      content = (
        <NicknameForm
          pin={pin}
          quizTitle={stage.lookup.quizTitle}
          notice={notice}
          submitting={joining}
          connecting={game.status === 'connecting' || game.status === 'reconnecting'}
          fieldError={fieldError}
          formError={
            formError ??
            (game.status === 'offline'
              ? "You're offline. Connect to the internet to join."
              : game.status === 'unreachable'
                ? "Can't reach the game server. If you're on a work or guest Wi-Fi, try mobile data — then tap Try again."
                : null)
          }
          onSubmit={(nickname) => void join(nickname)}
        />
      );
      // Christmas: the PIN is known now, so the host's own cast stands around the form.
      if (festive) content = <JoinCastStage cast={castOf(stage.lookup) ?? DEFAULT_CAST}>{content}</JoinCastStage>;
      break;
    case 'resuming':
      content = stage.error ? (
        <CenteredMessage
          icon={<IconRefresh size={44} />}
          iconTone="muted"
          title="Couldn't rejoin yet"
          actions={
            <Button variant="primary" size="lg" fullWidth onClick={() => { setStage({ ...stage, error: undefined }); void resume(stage.player); }}>
              Try again
            </Button>
          }
        >
          <p>{stage.error}</p>
        </CenteredMessage>
      ) : (
        <CenteredMessage icon={<Spinner size={44} />} iconTone="muted" title="Rejoining your game…">
          {stage.player.nickname ? <p>Welcome back, {stage.player.nickname}!</p> : null}
        </CenteredMessage>
      );
      break;
    case 'kicked':
      content = <KickedScreen message={stage.message} />;
      break;
    case 'ended':
      content = <JoinProblemScreen reason="ended" message={stage.message} pin={pin} onRetry={() => setLookupNonce((n) => n + 1)} />;
      break;
    case 'playing':
      showStatusBar = !!view;
      content = view ? (
        renderPlaying(view)
      ) : (
        <CenteredMessage icon={<Spinner size={44} />} iconTone="muted" title="Loading the game…" />
      );
      break;
  }

  function renderPlaying(v: PlayerView): ReactNode {
    const player = stage.kind === 'playing' ? stage.player : null;
    const q = v.question;
    switch (v.phase) {
      case 'LOBBY':
        return <LobbyScreen view={v} cast={hostCast ?? DEFAULT_CAST} />;
      case 'COUNTDOWN':
        return <CountdownScreen view={v} clockOffsetMs={game.clockOffsetMs} />;
      case 'QUESTION_OPEN': {
        if (!q || !player) return <CenteredMessage icon={<Spinner size={44} />} iconTone="muted" title="Get ready…" />;
        const sub = submission && submission.questionIndex === v.questionIndex ? submission : null;
        const accepted = v.myAnswer?.optionIds ?? (sub?.status === 'acked' ? sub.optionIds : null);
        if (accepted) {
          return <LockedInScreen question={q} optionIds={accepted} state="locked" note={sub?.message} deadline={v.deadline} clockOffsetMs={game.clockOffsetMs} />;
        }
        if (sub && (sub.status === 'sending' || sub.status === 'queued')) {
          return <LockedInScreen question={q} optionIds={sub.optionIds} state={sub.status} deadline={v.deadline} clockOffsetMs={game.clockOffsetMs} />;
        }
        const tooLate = sub?.status === 'rejected' && sub.code === 'too_late';
        // Ignore extra taps while an attempt for this question is in flight or accepted.
        const busy = () => {
          const cur = submissionRef.current;
          return !!cur && cur.questionIndex === v.questionIndex && cur.status !== 'rejected';
        };
        return (
          <AnswerScreen
            question={q}
            deadline={v.deadline}
            clockOffsetMs={game.clockOffsetMs}
            selection={selection}
            disabled={tooLate}
            problem={sub?.status === 'rejected' ? sub.message : null}
            onSelect={(optionId) => {
              if (busy()) return;
              if (q.type === 'multi') {
                setSelection((sel) => (sel.includes(optionId) ? sel.filter((id) => id !== optionId) : [...sel, optionId]));
                return;
              }
              void sendAnswer(player, { questionIndex: v.questionIndex, optionIds: [optionId], submissionId: newClientId() });
            }}
            onSubmitMulti={() => {
              if (selection.length === 0 || busy()) return;
              // Keep the options in display order.
              const ordered = q.options.map((o) => o.id).filter((id) => selection.includes(id));
              void sendAnswer(player, { questionIndex: v.questionIndex, optionIds: ordered, submissionId: newClientId() });
            }}
          />
        );
      }
      case 'ANSWER_LOCKED':
        return <TimesUpScreen answered={!!v.myAnswer || submission?.status === 'acked'} />;
      case 'REVEAL':
        return <RevealScreen view={v} />;
      case 'LEADERBOARD':
        return <LeaderboardScreen view={v} />;
      case 'PAUSED':
        return <PausedScreen view={v} clockOffsetMs={game.clockOffsetMs} answered={!!v.myAnswer || submission?.status === 'acked'} />;
      case 'FINISHED':
        return <FinishedScreen view={v} />;
      case 'CANCELLED':
        return <CancelledScreen />;
      default:
        return null;
    }
  }

  const showBanner = stage.kind === 'playing' || stage.kind === 'resuming' || stage.kind === 'nickname';

  return (
    <StageBackground decorations={decorationsForPhase(view?.phase)} className="flex flex-col">
      {showStatusBar && view ? (
        <PlayerStatusBar
          nickname={view.me.nickname}
          playerId={view.me.playerId}
          score={view.me.score}
          rank={view.me.rank}
          playerCount={view.playerCount}
          progress={view.questionIndex >= 0 && view.phase !== 'LOBBY' ? `Question ${view.questionIndex + 1} of ${view.totalQuestions}` : view.quizTitle}
        />
      ) : (
        <JoinHeader />
      )}
      <main id="main" className={joinMainClass(festive && stage.kind === 'nickname', 'max-w-xl')}>
        {content}
      </main>
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
      {showBanner ? <ConnectionBanner status={game.status} onRetry={game.retry} /> : null}
    </StageBackground>
  );
}

// ---------------------------------------------------------------------------
// Keep the phone awake during the game (Screen Wake Lock API, secure contexts only)
// ---------------------------------------------------------------------------

interface WakeLockSentinelLike {
  release(): Promise<void>;
}

function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const wl = (navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> } }).wakeLock;
    if (!wl) return;
    let sentinel: WakeLockSentinelLike | null = null;
    let disposed = false;
    const acquire = () => {
      if (document.visibilityState !== 'visible') return;
      wl.request('screen')
        .then((s) => {
          if (disposed) void s.release().catch(() => undefined);
          else sentinel = s;
        })
        .catch(() => undefined);
    };
    acquire();
    // The lock is released when the tab is hidden; take it again on return.
    document.addEventListener('visibilitychange', acquire);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', acquire);
      void sentinel?.release().catch(() => undefined);
    };
  }, [active]);
}
