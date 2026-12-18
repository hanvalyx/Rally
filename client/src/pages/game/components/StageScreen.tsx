/**
 * StageScreen — the projector picture for a StageView (shared by the host page, which is
 * designed to be projected directly, and the read-only /display page).
 *
 *   LOBBY          JoinBanner (PIN, QR, address) + roster slot
 *   COUNTDOWN      CountdownSplash (prompt + the question's image, if any; options are not sent yet)
 *   QUESTION_OPEN  QuestionStage + TimerRing + answered x / y
 *   PAUSED         the paused phase underneath, dimmed, with a "Paused" overlay
 *   ANSWER_LOCKED  QuestionStage with a "Time's up" notice (transient)
 *   REVEAL         QuestionStage + RevealBars + correct answer panel + explanation
 *   LEADERBOARD    top 10 with movement and streak flames (3+ in a row) (+ a join strip for late joiners)
 *   FINISHED       Podium (players with points only); nobody scored → "No points scored" + final standings
 *   CANCELLED      "This game was ended"
 *
 * Correct answers only ever come from `view.reveal`, which the server fills in REVEAL+.
 * Every screen is sized against the viewport height (vh / clamp) so it fits a 1080p or
 * 768p projector without scrolling.
 *
 * Santa (Christmas theme only; JoinBanner and Podium check useTheme(), which follows the game's
 * theme here): the lobby banner and the podium have Santa. In Santa mode the host's photo is read
 * from THIS browser's localStorage (useSantaPhoto) and becomes Santa's face. Host page and /display
 * opened in the same browser both see it; any other device (and every player's phone) has nothing
 * stored, so shows Rally's cartoon Santa.
 *
 * Christmas cast (Christmas theme only): the lobby gets a band above the join banner where the
 * host's two cast characters (view.cast, live-updated by session_state) ride their sleigh across
 * the screen. The band is its own row in the layout (never on top of the PIN, QR code, address or
 * roster) and the banner then leaves out its own Santa so the projector isn't crowded. On tall screens
 * (1080p projectors) the band grows so the faces read from the back of the room. With reduced motion
 * the sleigh stands still in the middle of the band. The artwork loads on demand (LazyChristmasCast).
 * The classic theme has no band.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DEFAULT_CAST } from '../../../../../shared/cast.ts';
import type { CastMemberView, PublicQuestion, RevealInfo, StageView } from '../../../../../shared/types.ts';
import {
  AnswerTile,
  CountdownSplash,
  JoinBanner,
  LeaderboardList,
  Podium,
  QuestionStage,
  RevealBars,
  StageBackground,
  TimerRing,
  displaySeconds,
} from '../../../game-ui/index.ts';
import { LazyChristmasCast } from '../../../game-ui/cast/LazyChristmasCast.tsx';
import { cx, ErrorState, formatNumber, formatPin, IconCheck, IconLock, IconPause, IconUsers, Logo, pluralize, useReducedMotion } from '../../../ui/index.ts';
import { useSantaPhoto } from '../../../lib/santaPhoto.ts';
import { useTheme } from '../../../lib/theme.tsx';

export interface StageScreenProps {
  view: StageView;
  clockOffsetMs: number;
  /** LOBBY: content under the join banner (host: roster with kick buttons). */
  lobbyExtra?: ReactNode;
  /** PAUSED overlay: actions (host: Resume). */
  pausedActions?: ReactNode;
  /** FINISHED / CANCELLED: actions under the podium (host: results link). */
  endActions?: ReactNode;
  className?: string;
}

/** Diameter of the projector timer ring, scaled to the viewport (width and height). */
function useRingSize(): number {
  const pick = () =>
    typeof window === 'undefined' ? 150 : Math.round(Math.min(200, Math.max(96, Math.min(window.innerWidth / 11, window.innerHeight / 7))));
  const [size, setSize] = useState(pick);
  useEffect(() => {
    const onResize = () => setSize(pick());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return size;
}

export function StageScreen({ view, clockOffsetMs, lobbyExtra, pausedActions, endActions, className }: StageScreenProps) {
  const ringSize = useRingSize();
  const santaPhoto = useSantaPhoto();
  const { theme } = useTheme();
  const paused = view.phase === 'PAUSED';
  const underlying = paused ? view.pausedFrom ?? 'QUESTION_OPEN' : view.phase;
  const pausedMs = paused ? view.pausedRemainingMs : null;

  let body: ReactNode;
  switch (underlying) {
    case 'LOBBY': {
      const castBand = theme === 'christmas';
      body = (
        <div className={cx('mx-auto flex w-full max-w-7xl flex-1 flex-col', castBand ? 'gap-[clamp(1rem,2.5vh,2rem)]' : 'gap-8')}>
          {castBand ? <LobbyCastBand cast={view.cast && view.cast.length > 0 ? view.cast : DEFAULT_CAST} /> : null}
          <JoinBanner
            pin={view.pin}
            joinUrl={view.joinUrl}
            qrSrc={`/api/sessions/${encodeURIComponent(view.sessionId)}/qr.svg`}
            quizTitle={view.quizTitle}
            playerCount={view.playerCount}
            locked={view.joinLocked}
            santaPhoto={santaPhoto}
            mascot={!castBand}
          />
          {lobbyExtra}
        </div>
      );
      break;
    }

    case 'COUNTDOWN':
      body = (
        <>
          <h1 className="sr-only">{`Question ${view.questionIndex + 1} of ${view.totalQuestions} is about to start`}</h1>
          <CountdownSplash
            questionNumber={view.questionIndex + 1}
            totalQuestions={view.totalQuestions}
            prompt={view.question?.prompt}
            type={view.question?.type}
            imageUrl={view.question?.imageUrl}
            imageAlt={view.question?.imageAlt}
            imageDisplay={view.question?.imageDisplay}
            endsAt={view.countdownEndsAt}
            clockOffsetMs={clockOffsetMs}
            pausedRemainingMs={pausedMs}
            className="flex-1"
          />
        </>
      );
      break;

    case 'QUESTION_OPEN':
    case 'ANSWER_LOCKED':
      body = view.question ? (
        <>
          <h1 className="sr-only">{`Question ${view.questionIndex + 1} of ${view.totalQuestions}`}</h1>
          <QuestionStage
            question={view.question}
            timer={
              underlying === 'QUESTION_OPEN' ? (
                <TimerRing
                  deadline={view.deadline}
                  durationMs={view.question.durationSec * 1000}
                  clockOffsetMs={clockOffsetMs}
                  pausedRemainingMs={pausedMs}
                  size={ringSize}
                />
              ) : undefined
            }
            answeredCount={view.answeredCount}
            playerCount={view.playerCount}
            notice={underlying === 'ANSWER_LOCKED' ? <TimesUpNotice /> : null}
          />
        </>
      ) : (
        <StageMessage title="Get ready…" />
      );
      break;

    case 'REVEAL':
      body =
        view.question && view.reveal ? (
          <>
            <h1 className="sr-only">{`Answer for question ${view.questionIndex + 1} of ${view.totalQuestions}`}</h1>
            <QuestionStage
              question={view.question}
              reveal={view.reveal}
              answeredCount={view.reveal.answeredCount}
              playerCount={view.playerCount}
            >
              <RevealPanel question={view.question} reveal={view.reveal} playerCount={view.playerCount} />
            </QuestionStage>
          </>
        ) : (
          <StageMessage title="Revealing the answer…" />
        );
      break;

    case 'LEADERBOARD':
      // Heading and join strip share one row so ten rows fit a 1080p / 768p screen.
      body = (
        <section aria-labelledby="stage-leaderboard-heading" className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-[clamp(0.75rem,2.5vh,2rem)]">
          <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
            <div className="flex flex-col gap-1">
              <p className="type-display font-bold text-[clamp(1rem,2.4vh,2rem)] text-flare">
                After question {view.questionIndex + 1} of {view.totalQuestions}
              </p>
              <h1 id="stage-leaderboard-heading" className="type-display font-extrabold text-[clamp(2rem,6.5vh,5rem)] leading-none text-white">
                Leaderboard
              </h1>
            </div>
            <div className="flex flex-col items-end gap-2">
              <p className="flex items-center gap-2 text-[clamp(1rem,0.8rem+0.5vw,1.5rem)] font-semibold text-stage-200">
                <IconUsers size={26} />
                {pluralize(view.playerCount, 'player')}
              </p>
              {!view.joinLocked ? <JoinBanner pin={view.pin} joinUrl={view.joinUrl} layout="compact" /> : null}
            </div>
          </div>
          <LeaderboardList entries={view.leaderboard ?? []} size="stage" limit={10} emptyMessage="No players yet" />
        </section>
      );
      break;

    case 'FINISHED': {
      // The podium only lists players who scored; nobody did (e.g. a poll-only quiz) → no winners.
      const podium = (view.podium ?? []).filter((e) => e.score > 0);
      body =
        podium.length > 0 ? (
          <section aria-labelledby="stage-podium-heading" className="mx-auto flex w-full max-w-6xl flex-1 flex-col items-center gap-[clamp(1rem,3vh,2.5rem)]">
            <div className="relative z-10 flex flex-col items-center gap-2 text-center">
              <p className="type-display font-bold text-[clamp(1.25rem,0.9rem+0.8vw,2rem)] text-flare">{view.quizTitle}</p>
              <h1 id="stage-podium-heading" className="type-display font-extrabold text-[clamp(2.75rem,1.5rem+3.4vw,5.5rem)] leading-none text-white">
                Final podium
              </h1>
            </div>
            <Podium entries={podium} size="stage" santaPhoto={santaPhoto} className="mt-auto" />
            {endActions ? <div className="relative z-10 flex flex-wrap justify-center gap-3">{endActions}</div> : null}
          </section>
        ) : (
          <section aria-labelledby="stage-podium-heading" className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-[clamp(0.75rem,2.5vh,2rem)]">
            <div className="flex flex-col items-center gap-2 text-center">
              <p className="type-display font-bold text-[clamp(1rem,2.4vh,2rem)] text-flare">{view.quizTitle}</p>
              <h1 id="stage-podium-heading" className="type-display font-extrabold text-[clamp(1.75rem,5vh,4rem)] leading-none text-white">
                No points scored — thanks for playing!
              </h1>
            </div>
            <LeaderboardList
              entries={view.leaderboard ?? []}
              size="stage"
              limit={10}
              showLastPoints={false}
              showMovement={false}
              label="Final standings"
              emptyMessage="No players joined this game"
            />
            {endActions ? <div className="flex flex-wrap justify-center gap-3">{endActions}</div> : null}
          </section>
        );
      break;
    }

    case 'CANCELLED':
      body = (
        <StageMessage
          headingLevel={1}
          title="This game was ended"
          description="The host ended the game early. Thanks for playing!"
          actions={endActions}
        />
      );
      break;

    default:
      body = <StageMessage title="Get ready…" />;
  }

  return (
    <div className={cx('relative flex min-h-0 flex-1 flex-col', className)}>
      {/* While paused the question is dimmed and inert (hidden from AT); the overlay carries the state. */}
      <div className={cx('flex min-h-0 flex-1 flex-col', paused && 'opacity-35 blur-[2px] motion-reduce:blur-none')} inert={paused}>
        {body}
      </div>
      {paused ? <PausedOverlay remainingMs={pausedMs} actions={pausedActions} /> : null}
      <PhaseAnnouncer view={view} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

/** One pass of the sleigh across the band (ms). */
const SLEIGH_PASS_MS = 26000;

/**
 * Progress of a pass: glide in, slow down to drift through the middle of the room's view, glide
 * out, then a short beat off-screen before the next pass. Shared by both nested layers (below), so
 * their sum stays a single smooth motion.
 */
const SLEIGH_PROGRESS: ReadonlyArray<{ offset: number; p: number; easing?: string }> = [
  { offset: 0, p: 0, easing: 'cubic-bezier(0.3, 0, 0.6, 1)' },
  { offset: 0.34, p: 0.4, easing: 'linear' },
  { offset: 0.62, p: 0.6, easing: 'cubic-bezier(0.4, 0, 0.7, 1)' },
  { offset: 0.94, p: 1 },
  { offset: 1, p: 1 },
];

/**
 * Lobby band (Christmas): the cast's sleigh glides across, left to right, in its own row above the
 * join banner. Height follows the viewport:
 *  - under 900px tall: clamp(5rem, 18vh, 12rem), so 720p / 768p projectors keep the PIN and QR code on
 *    screen;
 *  - from 900px tall: clamp(12rem, 24vh, 15rem) (240px at 1080p: the faces are ≈ 70px tall, readable
 *    from the back of the room). To pay for that without pushing the first row of player names under
 *    the host's control bar, the band sits a little closer to the banner and, on screens wide enough
 *    that the logo is left of this 80rem column (≥ 1500px), rises into the otherwise empty top bar
 *    (StageTopBar's 3.5rem row). It stays its own row: never over the PIN, QR code, address or roster.
 * The band clips its content and fades it out at both ends.
 *
 * Motion without a stylesheet: two nested layers move together with the Web Animations API (transform
 * only). The outer layer is as wide as the band and slides 0 → 100% of its width; the sleigh inside
 * it slides −100% → 0 of its own width. With the same progress curve their sum runs from "just off the
 * left edge" to "just off the right edge" whatever the band's and sleigh's sizes. Without motion
 * (reduced motion, no WAAPI, server render) the inline styles centre the sleigh in the band.
 */
function LobbyCastBand({ cast }: { cast: readonly CastMemberView[] }) {
  const reducedMotion = useReducedMotion();
  const outerRef = useRef<HTMLDivElement>(null);
  const sleighRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const outer = outerRef.current;
    const sleigh = sleighRef.current;
    if (reducedMotion || !outer || !sleigh || typeof outer.animate !== 'function') return;
    const frames = (from: number, to: number): Keyframe[] =>
      SLEIGH_PROGRESS.map(({ offset, p, easing }) => ({ offset, ...(easing ? { easing } : {}), transform: `translateX(${from + (to - from) * p}%)` }));
    const timing: KeyframeAnimationOptions = { duration: SLEIGH_PASS_MS, iterations: Infinity };
    const a = outer.animate(frames(0, 100), timing);
    const b = sleigh.animate(frames(-100, 0), timing);
    return () => {
      a.cancel();
      b.cancel();
    };
  }, [reducedMotion]);

  return (
    <div
      aria-hidden="true"
      data-cast-band="lobby"
      className={cx(
        'pointer-events-none relative h-[clamp(5rem,18vh,12rem)] w-full shrink-0 overflow-hidden [mask-image:linear-gradient(90deg,transparent,#000_7%,#000_93%,transparent)]',
        '[@media(min-height:900px)]:-mb-3 [@media(min-height:900px)]:h-[clamp(12rem,24vh,15rem)] [@media(min-height:900px)_and_(min-width:1500px)]:-mt-14',
      )}
    >
      <SnowDrift />
      <div ref={outerRef} className="absolute inset-0" style={{ transform: 'translateX(50%)' }}>
        <div ref={sleighRef} className="absolute bottom-0 left-0 top-[7%] flex" style={{ transform: 'translateX(-50%)' }}>
          <LazyChristmasCast cast={[...cast]} scene="sleigh" className="h-full w-auto" />
        </div>
      </div>
    </div>
  );
}

/** Soft snowy hills along the bottom of the lobby band (the sleigh's track). */
function SnowDrift() {
  return (
    <svg viewBox="0 0 1200 40" preserveAspectRatio="none" focusable="false" className="absolute inset-x-0 bottom-0 h-[22%] w-full">
      <path d="M0 22C140 8 260 10 400 18S660 30 800 20S1060 6 1200 16V40H0Z" fill="#ffffff" opacity="0.10" />
      <path d="M0 32C180 22 330 24 520 30S860 36 1000 28S1140 22 1200 26V40H0Z" fill="#eaf6ff" opacity="0.22" />
    </svg>
  );
}

function TimesUpNotice() {
  return (
    <p className="inline-flex items-center gap-3 self-start rounded-full bg-flare px-5 py-2 text-[clamp(1.1rem,0.9rem+0.5vw,1.6rem)] font-bold text-ink">
      <IconLock size={22} />
      Time's up! Revealing the answer…
    </p>
  );
}

/** Reveal: answer distribution + the correct answer(s) in full text. */
function RevealPanel({ question, reveal, playerCount }: { question: PublicQuestion; reveal: RevealInfo; playerCount: number }) {
  const correctIds = new Set(reveal.correctOptionIds);
  const correct = question.options.map((option, index) => ({ option, index })).filter(({ option }) => correctIds.has(option.id));
  const total = Math.max(playerCount, reveal.answeredCount);
  const pct = total > 0 ? Math.round((reveal.correctCount / total) * 100) : 0;

  return (
    <div className="mt-auto grid items-end gap-[clamp(1.25rem,2.5vw,3rem)] pt-3 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <RevealBars
        options={question.options}
        counts={reveal.counts}
        correctOptionIds={reveal.correctOptionIds}
        scored={question.scored}
        size="stage"
      />
      <div className="flex flex-col gap-4">
        {question.scored && correct.length > 0 ? (
          <>
            <p className="flex items-center gap-2 type-display font-bold text-[clamp(1.25rem,0.9rem+0.8vw,2rem)] text-good-bright">
              <IconCheck size={30} strokeWidth={3} />
              {correct.length > 1 ? 'Correct answers' : 'Correct answer'}
            </p>
            {/* Stage-sized tiles: the answer is the most important text on this screen. */}
            <ul className="flex flex-col gap-3" aria-label={correct.length > 1 ? 'Correct answers' : 'Correct answer'}>
              {correct.map(({ option, index }) => (
                <AnswerTile
                  key={option.id}
                  as="li"
                  option={option}
                  index={index}
                  size="lg"
                  count={reveal.counts[option.id] ?? 0}
                  imageClassName={correct.length > 1 ? 'max-h-[clamp(3.5rem,8vh,7rem)]' : 'max-h-[clamp(5rem,14vh,12rem)]'}
                />
              ))}
            </ul>
            <p className="text-[clamp(1.1rem,0.85rem+0.6vw,1.75rem)] font-semibold text-stage-200">
              <span className="scoreboard text-[1.5em] leading-none text-white">{formatNumber(reveal.correctCount)}</span> of{' '}
              {pluralize(total, 'player')} got it right
              <span className="text-stage-300"> · {pct}%</span>
              {/* Multi-select partial credit (players who found some of the answers). */}
              {(reveal.partialCount ?? 0) > 0 ? <span className="text-stage-300"> · {formatNumber(reveal.partialCount)} partly right</span> : null}
            </p>
          </>
        ) : (
          <>
            <p className="type-display font-bold text-[clamp(1.25rem,0.9rem+0.8vw,2rem)] text-flare">Poll results</p>
            <p className="text-[clamp(1.1rem,0.85rem+0.6vw,1.75rem)] font-semibold text-stage-200">
              No right answer, no points.{' '}
              <span className="text-white">{pluralize(reveal.answeredCount, 'vote')}</span> in.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function PausedOverlay({ remainingMs, actions }: { remainingMs: number | null; actions?: ReactNode }) {
  return (
    <div className="absolute inset-0 z-20 grid place-items-center p-6">
      <div
        className="flex max-w-xl flex-col items-center gap-5 rounded-sheet bg-stage-800/95 px-10 py-10 text-center shadow-pop ring-1 ring-white/15 motion-safe:animate-pop-in"
      >
        <span className="grid h-20 w-20 place-items-center rounded-full bg-flare text-ink">
          <IconPause size={40} />
        </span>
        <h2 className="type-display font-extrabold text-[clamp(2.25rem,1.4rem+2.2vw,4rem)] leading-none text-white">Paused</h2>
        {remainingMs !== null ? (
          <p className="text-[clamp(1.1rem,0.85rem+0.6vw,1.6rem)] font-semibold text-stage-200">
            <span className="scoreboard text-[1.4em] text-white">{displaySeconds(remainingMs)}</span> seconds left when we resume
          </p>
        ) : null}
        {actions ? <div className="flex flex-wrap justify-center gap-3">{actions}</div> : null}
      </div>
    </div>
  );
}

export function StageMessage({
  title,
  description,
  actions,
  headingLevel = 2,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  headingLevel?: 1 | 2;
}) {
  const H = headingLevel === 1 ? 'h1' : 'h2';
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-5 px-6 py-16 text-center">
      <H className="type-display font-extrabold text-[clamp(2.25rem,1.4rem+2.4vw,4.5rem)] leading-none text-white">{title}</H>
      {description ? <p className="max-w-[40ch] text-[clamp(1.1rem,0.85rem+0.6vw,1.75rem)] text-stage-200">{description}</p> : null}
      {actions ? <div className="mt-2 flex flex-wrap justify-center gap-3">{actions}</div> : null}
    </div>
  );
}

/**
 * Full-page "Can't reach the game server" state (host + projector), shown when the socket
 * still has not connected after repeated attempts. socket.io keeps retrying meanwhile.
 */
export function UnreachableScreen({ onRetry, actions }: { onRetry: () => void; actions?: ReactNode }) {
  return (
    <StageBackground as="main" id="main" className="grid place-items-center p-6">
      <ErrorState
        className="w-full max-w-lg"
        title="Can't reach the game server"
        message="Check the Wi-Fi or network connection. Work and guest networks sometimes block live connections — if this keeps happening, try another network or a phone hotspot. We'll keep trying in the background."
        onRetry={onRetry}
        actions={actions}
      />
    </StageBackground>
  );
}

/** Slim brand strip above the stage: logo, quiz title, and the PIN for late joiners. */
export function StageTopBar({ view, right }: { view: StageView | null; right?: ReactNode }) {
  const showPin = !!view && view.phase !== 'LOBBY' && !view.joinLocked && view.phase !== 'FINISHED' && view.phase !== 'CANCELLED';
  return (
    <div className="flex min-h-14 flex-wrap items-center gap-x-6 gap-y-2 px-[clamp(1rem,3vw,3rem)] pt-4">
      <Logo size="sm" />
      {view && view.phase !== 'LOBBY' ? <p className="min-w-0 flex-1 truncate text-base font-semibold text-stage-200">{view.quizTitle}</p> : <span className="flex-1" />}
      {showPin && view ? (
        <p className="flex items-baseline gap-2 text-base font-semibold text-stage-200">
          Join with PIN
          <span className="scoreboard text-2xl leading-none text-flare" aria-hidden="true">
            {formatPin(view.pin)}
          </span>
          <span className="sr-only">{view.pin.split('').join(' ')}</span>
        </p>
      ) : null}
      {right}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Screen-reader announcements for phase changes (host + display)
// ---------------------------------------------------------------------------

function announcementFor(view: StageView): string {
  const q = `question ${view.questionIndex + 1} of ${view.totalQuestions}`;
  switch (view.phase) {
    case 'QUESTION_OPEN':
      return `Answers open for ${q}.`;
    case 'ANSWER_LOCKED':
      return "Time's up.";
    case 'REVEAL': {
      const r = view.reveal;
      if (!r || !view.question) return 'Answer revealed.';
      if (!view.question.scored) return `Poll closed with ${pluralize(r.answeredCount, 'vote')}.`;
      const names = view.question.options.filter((o) => r.correctOptionIds.includes(o.id)).map((o) => o.text || o.imageAlt).join(', ');
      const partly = (r.partialCount ?? 0) > 0 ? ` ${r.partialCount} partly right.` : '';
      return `Answer revealed: ${names}. ${r.correctCount} of ${pluralize(view.playerCount, 'player')} got it right.${partly}`;
    }
    case 'LEADERBOARD': {
      const top = view.leaderboard?.[0];
      return top ? `Leaderboard. ${top.nickname} leads with ${formatNumber(top.score)} points.` : 'Leaderboard.';
    }
    case 'FINISHED': {
      const winners = (view.podium ?? []).filter((e) => e.rank === 1 && e.score > 0).map((e) => e.nickname);
      return winners.length ? `Game over. First place: ${winners.join(', ')}.` : 'Game over. No points were scored — thanks for playing!';
    }
    case 'PAUSED':
      return 'Game paused.';
    case 'CANCELLED':
      return 'The game was ended.';
    default:
      return '';
  }
}

function PhaseAnnouncer({ view }: { view: StageView }) {
  const [message, setMessage] = useState('');
  const key = `${view.phase}:${view.questionIndex}`;
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (last.current === key) return;
    const first = last.current === null;
    last.current = key;
    if (first) return; // don't announce the initial screen on load
    setMessage(announcementFor(view));
    // Only re-announce when the phase or question changes (not on every answer count update).
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <p aria-live="polite" className="sr-only">
      {message}
    </p>
  );
}
