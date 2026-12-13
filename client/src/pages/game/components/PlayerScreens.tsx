/**
 * Phone screens for a joined player, one per phase of the PlayerView. Purely
 * presentational: JoinPage owns the socket, answer submission and announcements.
 * Every screen is a flex column meant to fill the space under the PlayerStatusBar.
 */
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { PlayerView, PublicOption, PublicQuestion } from '../../../../../shared/types.ts';
import {
  CountdownSplash,
  LeaderboardList,
  movementOf,
  PhoneAnswerButton,
  PhoneAnswerGrid,
  Podium,
  QUESTION_TYPE_HINTS,
  TimerBar,
  TimerRing,
} from '../../../game-ui/index.ts';
import {
  Avatar,
  Button,
  cx,
  formatNumber,
  formatOrdinal,
  IconAlert,
  IconCheck,
  IconClock,
  IconInfo,
  IconLock,
  IconPause,
  IconSparkle,
  IconStop,
  IconTrophy,
  IconUsers,
  IconX,
  pluralize,
  Spinner,
} from '../../../ui/index.ts';
import { OptionChip } from './OptionChip.tsx';

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------

export function CenteredMessage({
  icon,
  iconTone = 'flare',
  title,
  children,
  actions,
  className,
}: {
  icon?: ReactNode;
  iconTone?: 'flare' | 'good' | 'bad' | 'muted';
  title: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  const tone = {
    flare: 'bg-flare text-ink',
    good: 'bg-good-bright text-ink',
    bad: 'bg-bad-bright text-ink',
    muted: 'bg-stage-700 text-stage-100',
  }[iconTone];
  return (
    <div className={cx('flex flex-1 flex-col items-center justify-center gap-5 px-6 py-10 text-center', className)}>
      {icon ? <span className={cx('grid h-24 w-24 place-items-center rounded-full motion-safe:animate-pop-in', tone)}>{icon}</span> : null}
      <h1 className="type-display font-extrabold text-[2.5rem] leading-none text-white">{title}</h1>
      {children ? <div className="flex max-w-sm flex-col items-center gap-3 text-lg text-stage-200">{children}</div> : null}
      {actions ? <div className="mt-2 flex w-full max-w-sm flex-col gap-3">{actions}</div> : null}
    </div>
  );
}

function optionsById(question: PublicQuestion | null, ids: readonly string[]): { option: PublicOption; index: number }[] {
  if (!question) return [];
  const wanted = new Set(ids);
  return question.options.map((option, index) => ({ option, index })).filter(({ option }) => wanted.has(option.id));
}

function SectionLabel({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h2 id={id} className="text-sm font-bold uppercase tracking-wide text-stage-200">
      {children}
    </h2>
  );
}

// ---------------------------------------------------------------------------
// LOBBY
// ---------------------------------------------------------------------------

export function LobbyScreen({ view }: { view: PlayerView }) {
  return (
    <CenteredMessage icon={<IconCheck size={52} strokeWidth={3} />} iconTone="good" title="You're in!">
      <p>See your name on the big screen?</p>
      <p className="flex max-w-full items-center gap-3 rounded-full bg-stage-800 py-2 pl-2 pr-5 text-2xl font-bold text-white ring-1 ring-white/10">
        <Avatar name={view.me.nickname} id={view.me.playerId} size="md" decorative />
        <span className="truncate">{view.me.nickname}</span>
      </p>
      <p className="flex items-center gap-2">
        <IconUsers size={20} className="text-stage-300" />
        {pluralize(view.playerCount, 'player')} in the lobby
      </p>
      <p className="text-base text-stage-300">
        Waiting for the host to start <span className="font-semibold text-stage-100">{view.quizTitle}</span>…
      </p>
    </CenteredMessage>
  );
}

// ---------------------------------------------------------------------------
// COUNTDOWN
// ---------------------------------------------------------------------------

export function CountdownScreen({ view, clockOffsetMs }: { view: PlayerView; clockOffsetMs: number }) {
  return (
    <>
      <h1 className="sr-only">{`Question ${view.questionIndex + 1} of ${view.totalQuestions}`}</h1>
      <CountdownSplash
        size="phone"
        questionNumber={view.questionIndex + 1}
        totalQuestions={view.totalQuestions}
        prompt={view.question?.prompt}
        type={view.question?.type}
        endsAt={view.countdownEndsAt}
        clockOffsetMs={clockOffsetMs}
        className="flex-1"
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// QUESTION_OPEN — answering
// ---------------------------------------------------------------------------

export interface AnswerScreenProps {
  question: PublicQuestion;
  deadline: number | null;
  clockOffsetMs: number;
  /** Multi-select: the toggled option ids. Single: the option being sent (if any). */
  selection: string[];
  onSelect: (optionId: string) => void;
  onSubmitMulti: () => void;
  /** Buttons disabled (sending, offline, too late…). */
  disabled: boolean;
  /** A problem with the last attempt (e.g. "That option is not part of this question"). */
  problem?: string | null;
}

/**
 * Long prompts are clamped to 4 lines so the answer buttons stay big; when the text
 * really is cut off, a "Show full question" toggle reveals the rest.
 */
function ExpandablePrompt({ prompt }: { prompt: string }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const id = useId();

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || expanded) return;
    const measure = () => setOverflowing(el.scrollHeight > el.clientHeight + 1);
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [prompt, expanded]);

  return (
    <>
      <h1 ref={ref} id={id} className={cx('mt-0.5 break-words text-xl font-bold leading-snug text-white', !expanded && 'line-clamp-4')}>
        {prompt}
      </h1>
      {overflowing || expanded ? (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded((e) => !e)}
          className="mt-1 inline-flex min-h-10 items-center gap-1 rounded-lg px-1 text-sm font-bold text-flare underline underline-offset-4"
        >
          {expanded ? 'Show less' : 'Show full question'}
        </button>
      ) : null}
    </>
  );
}

export function AnswerScreen({ question, deadline, clockOffsetMs, selection, onSelect, onSubmitMulti, disabled, problem }: AnswerScreenProps) {
  const multi = question.type === 'multi';
  const n = question.options.length;
  return (
    <div className="flex flex-1 flex-col gap-3 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-flare">{QUESTION_TYPE_HINTS[question.type]}</p>
          <ExpandablePrompt key={question.id} prompt={question.prompt} />
        </div>
        <TimerRing deadline={deadline} durationMs={question.durationSec * 1000} clockOffsetMs={clockOffsetMs} size={64} />
      </div>
      {question.imageUrl ? (
        <img src={question.imageUrl} alt={question.imageAlt} className="max-h-28 self-center rounded-xl object-contain" />
      ) : null}
      {problem ? (
        <p role="alert" className="flex items-start gap-2 rounded-control bg-bad-bright/10 px-3 py-2 text-sm font-semibold text-bad-bright ring-1 ring-bad-bright/40">
          <IconAlert size={18} className="mt-px shrink-0" />
          {problem}
        </p>
      ) : null}
      {/* Full answer text: a long option gets a taller row (the page scrolls) rather than "…". */}
      <PhoneAnswerGrid count={n} growToFit>
        {question.options.map((o, i) => (
          <PhoneAnswerButton
            key={o.id}
            option={o}
            index={i}
            onSelect={onSelect}
            multi={multi}
            selected={selection.includes(o.id)}
            disabled={disabled}
            fullText
          />
        ))}
      </PhoneAnswerGrid>
      {multi ? (
        <Button variant="primary" size="xl" fullWidth onClick={onSubmitMulti} disabled={disabled || selection.length === 0}>
          {selection.length === 0 ? 'Pick one or more' : `Submit ${pluralize(selection.length, 'answer')}`}
        </Button>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Answer sent / locked in (still QUESTION_OPEN)
// ---------------------------------------------------------------------------

export function LockedInScreen({
  question,
  optionIds,
  state,
  note,
  deadline,
  clockOffsetMs,
}: {
  question: PublicQuestion;
  optionIds: string[];
  /** sending = waiting for ack; queued = offline, will resend; locked = accepted. */
  state: 'sending' | 'queued' | 'locked';
  note?: string | null;
  deadline: number | null;
  clockOffsetMs: number;
}) {
  const picked = optionsById(question, optionIds);
  const title = state === 'locked' ? 'Answer locked in' : state === 'queued' ? 'Saving your answer…' : 'Sending…';
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-5 px-5 py-8 text-center">
      {state === 'locked' ? (
        <span className="grid h-24 w-24 place-items-center rounded-full bg-flare text-ink motion-safe:animate-pop-in">
          <IconLock size={44} />
        </span>
      ) : (
        <span className="grid h-24 w-24 place-items-center rounded-full bg-stage-700 text-flare">
          <Spinner size={44} />
        </span>
      )}
      <h1 className="type-display font-extrabold text-[2.25rem] leading-none text-white">{title}</h1>
      <p className="max-w-sm text-lg text-stage-200">
        {state === 'queued'
          ? "You're offline. We'll send it the moment you're back — it still counts if it arrives in time."
          : state === 'sending'
            ? 'Hold on a moment…'
            : 'Hang tight — the answer is revealed when time runs out.'}
      </p>
      {note ? <p className="max-w-sm text-base font-semibold text-flare">{note}</p> : null}
      {picked.length > 0 ? (
        <ul aria-label="Your answer" className="flex w-full max-w-sm flex-col gap-2 text-left">
          {picked.map(({ option, index }) => (
            <OptionChip key={option.id} as="li" option={option} index={index} />
          ))}
        </ul>
      ) : null}
      <TimerBar
        deadline={deadline}
        durationMs={question.durationSec * 1000}
        clockOffsetMs={clockOffsetMs}
        announce={false}
        className="w-full max-w-sm"
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// ANSWER_LOCKED (transient)
// ---------------------------------------------------------------------------

export function TimesUpScreen({ answered }: { answered: boolean }) {
  return (
    <CenteredMessage icon={<IconClock size={48} />} title="Time's up!">
      <p>{answered ? "Your answer is in. Let's see how you did…" : 'No answer this time. Get ready for the reveal…'}</p>
    </CenteredMessage>
  );
}

// ---------------------------------------------------------------------------
// REVEAL
// ---------------------------------------------------------------------------

export type RevealKind = 'correct' | 'incorrect' | 'none' | 'poll';

export function revealKind(view: PlayerView): RevealKind | null {
  const r = view.result;
  if (!r) return null;
  if (r.correct === null || view.question?.scored === false) return 'poll';
  if (!r.answered) return 'none';
  return r.correct ? 'correct' : 'incorrect';
}

export function RevealScreen({ view }: { view: PlayerView }) {
  const r = view.result;
  const q = view.question;
  const kind = revealKind(view);
  if (!r || !kind) {
    return <CenteredMessage icon={<Spinner size={44} />} iconTone="muted" title="Revealing…" />;
  }
  const correct = optionsById(q, r.correctOptionIds);
  const mine = optionsById(q, view.myAnswer?.optionIds ?? []);
  const correctSet = new Set(r.correctOptionIds);

  const look = {
    correct: { box: 'bg-good-bright text-ink', icon: <IconCheck size={48} strokeWidth={3} />, title: 'Correct!' },
    incorrect: { box: 'bg-bad-bright text-ink', icon: <IconX size={48} strokeWidth={3} />, title: 'Not quite' },
    none: { box: 'bg-stage-700 text-white', icon: <IconClock size={44} />, title: 'No answer' },
    poll: { box: 'bg-flare text-ink', icon: <IconSparkle size={44} />, title: 'Thanks for voting!' },
  }[kind];

  return (
    <div className="flex flex-1 flex-col gap-5 px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-5">
      <div className={cx('flex flex-col items-center gap-2 rounded-sheet px-6 py-7 text-center motion-safe:animate-pop-in', look.box)}>
        <span aria-hidden="true">{look.icon}</span>
        <h1 className="type-display font-extrabold text-[2.75rem] leading-none">{look.title}</h1>
        {kind === 'poll' ? (
          <p className="text-base font-semibold">Polls have no right answer and no points.</p>
        ) : (
          <p className="flex items-baseline gap-2 font-semibold">
            <span className="scoreboard text-[2.5rem] leading-none">+{formatNumber(r.pointsAwarded)}</span>
            <span>points</span>
          </p>
        )}
        {kind === 'none' ? <p className="text-base font-medium text-stage-100">Time ran out before you answered.</p> : null}
      </div>

      {kind !== 'poll' && correct.length > 0 && kind !== 'correct' ? (
        <section aria-labelledby="reveal-correct" className="flex flex-col gap-2">
          <SectionLabel id="reveal-correct">{correct.length > 1 ? 'Correct answers' : 'Correct answer'}</SectionLabel>
          <ul className="flex flex-col gap-2">
            {correct.map(({ option, index }) => (
              <OptionChip key={option.id} as="li" option={option} index={index} tag="correct" />
            ))}
          </ul>
        </section>
      ) : null}

      {mine.length > 0 ? (
        <section aria-labelledby="reveal-mine" className="flex flex-col gap-2">
          <SectionLabel id="reveal-mine">Your answer</SectionLabel>
          <ul className="flex flex-col gap-2">
            {mine.map(({ option, index }) => {
              const tag = kind === 'poll' ? 'mine' : correctSet.has(option.id) ? 'correct' : 'incorrect';
              return <OptionChip key={option.id} as="li" option={option} index={index} tag={tag} dim={tag === 'incorrect'} />;
            })}
          </ul>
        </section>
      ) : null}

      {r.explanation ? (
        <div className="flex items-start gap-3 rounded-tile bg-white/[0.07] p-4 text-base text-stage-50 ring-1 ring-white/10">
          <IconInfo size={22} className="mt-0.5 shrink-0 text-flare" />
          <p>{r.explanation}</p>
        </div>
      ) : null}

      <p className="mt-auto text-center text-base text-stage-200">
        Total score <span className="scoreboard text-2xl text-white">{formatNumber(view.me.score)}</span>
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// LEADERBOARD
// ---------------------------------------------------------------------------

export function LeaderboardScreen({ view }: { view: PlayerView }) {
  const { me } = view;
  const top = view.leaderboardTop ?? [];
  const inTop = top.some((e) => e.playerId === me.playerId);
  const m = me.rank !== null ? movementOf({ rank: me.rank, previousRank: me.previousRank }) : null;
  const last = view.questionIndex >= view.totalQuestions - 1;
  const gained = view.result?.pointsAwarded ?? 0;
  // Everyone on 0 points shares rank 1 (e.g. after a poll): don't call that "1st".
  const placed = me.rank !== null && me.score > 0;

  return (
    <div className="flex flex-1 flex-col gap-5 px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-5">
      <div className="flex flex-col items-center gap-2 text-center">
        <p className="text-sm font-bold text-flare">
          After question {view.questionIndex + 1} of {view.totalQuestions}
        </p>
        <h1 className="type-display font-extrabold text-[2.75rem] leading-none text-white">
          {placed && me.rank !== null ? `You're ${formatOrdinal(me.rank)}` : 'Leaderboard'}
        </h1>
        {m && placed ? <MovementPill kind={m.kind} places={m.places} /> : null}
        <p className="text-lg text-stage-200">
          <span className="scoreboard text-2xl text-white">{formatNumber(me.score)}</span> points
          {gained > 0 ? <span className="text-good-bright"> · +{formatNumber(gained)} this round</span> : null}
        </p>
      </div>
      <LeaderboardList entries={top} highlightPlayerId={me.playerId} size="phone" label="Top 5" emptyMessage="No scores yet" />
      {!inTop && me.rank !== null ? (
        <p className="flex items-center justify-between rounded-tile bg-flare px-4 py-3 font-semibold text-ink">
          <span>
            You ·{' '}
            {placed ? (
              <>
                <span className="scoreboard">{formatOrdinal(me.rank)}</span> of {view.playerCount}
              </>
            ) : (
              'no points yet'
            )}
          </span>
          <span className="scoreboard text-xl">{formatNumber(me.score)}</span>
        </p>
      ) : null}
      <p className="mt-auto text-center text-base text-stage-300">{last ? 'Final results coming up…' : 'Next question coming up…'}</p>
    </div>
  );
}

function MovementPill({ kind, places }: { kind: 'up' | 'down' | 'same' | 'new'; places: number }) {
  const text =
    kind === 'up'
      ? `Up ${pluralize(places, 'place')}`
      : kind === 'down'
        ? `Down ${pluralize(places, 'place')}`
        : kind === 'new'
          ? 'On the board!'
          : 'Holding steady';
  const tone =
    kind === 'up' ? 'bg-good-bright/15 text-good-bright' : kind === 'down' ? 'bg-bad-bright/15 text-bad-bright' : 'bg-white/10 text-stage-100';
  return (
    <p className={cx('inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-bold', tone)}>
      <span aria-hidden="true">{kind === 'up' ? '▲' : kind === 'down' ? '▼' : kind === 'new' ? '★' : '–'}</span>
      {text}
    </p>
  );
}

// ---------------------------------------------------------------------------
// FINISHED / PAUSED / CANCELLED / removed
// ---------------------------------------------------------------------------

export function FinishedScreen({ view }: { view: PlayerView }) {
  const { me } = view;
  // Podium = top 3 ranks among players who scored (StageView.podium contract): with 0 points
  // everyone ties for 1st, which is not a win.
  const podium = (view.leaderboardTop ?? []).filter((e) => e.rank <= 3 && e.score > 0);
  const scored = me.score > 0;
  const won = scored && me.rank === 1;
  return (
    <div className="flex flex-1 flex-col items-center gap-4 px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-6 text-center">
      <p className="relative z-10 text-sm font-bold text-flare">{view.quizTitle}</p>
      <h1 className="relative z-10 flex items-center gap-3 type-display font-extrabold text-[2.75rem] leading-none text-white">
        {won ? <IconTrophy size={40} className="text-flare" /> : null}
        {won ? 'You won!' : scored ? 'Game over' : 'Thanks for playing!'}
      </h1>
      {!scored ? (
        <p className="relative z-10 text-xl text-stage-100">
          {podium.length === 0 ? 'No winners this time — nobody scored any points.' : 'No points this time — better luck next game!'}
        </p>
      ) : me.rank !== null ? (
        <p className="relative z-10 text-xl text-stage-100">
          You finished <span className="scoreboard text-2xl text-flare">{formatOrdinal(me.rank)}</span> of {view.playerCount}
        </p>
      ) : null}
      <p className="relative z-10 text-lg text-stage-200">
        <span className="scoreboard text-[2.25rem] leading-none text-white">{formatNumber(me.score)}</span> points
      </p>
      {podium.length > 0 ? <Podium entries={podium} highlightPlayerId={me.playerId} size="phone" className="mt-2" /> : null}
      <div className="relative z-10 mt-auto flex w-full max-w-sm flex-col gap-3 pt-4">
        <Button to="/join" variant="secondary" size="lg" fullWidth>
          Join another game
        </Button>
      </div>
    </div>
  );
}

export function PausedScreen({ view, clockOffsetMs, answered }: { view: PlayerView; clockOffsetMs: number; answered: boolean }) {
  const midQuestion = view.pausedFrom === 'QUESTION_OPEN' && view.question;
  return (
    <CenteredMessage icon={<IconPause size={44} />} title="Paused">
      <p>The host paused the game. Stay tuned!</p>
      {midQuestion && view.question ? (
        <>
          <TimerBar
            deadline={null}
            durationMs={view.question.durationSec * 1000}
            clockOffsetMs={clockOffsetMs}
            pausedRemainingMs={view.pausedRemainingMs}
            announce={false}
            className="w-72 max-w-full"
          />
          <p className="text-base">{answered ? 'Your answer is safe.' : 'You can still answer when the game resumes.'}</p>
        </>
      ) : null}
    </CenteredMessage>
  );
}

export function CancelledScreen() {
  return (
    <CenteredMessage
      icon={<IconStop size={40} />}
      iconTone="muted"
      title="Game ended"
      actions={
        <Button to="/join" variant="secondary" size="lg" fullWidth>
          Join another game
        </Button>
      }
    >
      <p>The host ended this game early. Thanks for playing!</p>
    </CenteredMessage>
  );
}

export function KickedScreen({ message }: { message: string }) {
  return (
    <CenteredMessage
      icon={<IconX size={48} strokeWidth={3} />}
      iconTone="bad"
      title="You were removed"
      actions={
        <Button to="/join" variant="secondary" size="lg" fullWidth>
          Join a different game
        </Button>
      }
    >
      <p>{message}</p>
    </CenteredMessage>
  );
}
