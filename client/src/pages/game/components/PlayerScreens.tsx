/**
 * Phone screens for a joined player, one per phase of the PlayerView. Purely
 * presentational: JoinPage owns the socket, answer submission and announcements.
 * Every screen is a flex column meant to fill the space under the PlayerStatusBar.
 *
 * Personal feedback (game-ui/feedback.ts) is shown only after a question: REVEAL (outcome incl.
 * partial credit, points, streak), LEADERBOARD (rank change, chase / lead, encouragement) and
 * FINISHED (one extra line). The question and countdown screens never show it.
 *
 * Christmas theme: the lobby ("You're in!") shows the host's two cast characters waving
 * (game-ui/cast, from the PIN lookup) in place of the check mark. Decorative (aria-hidden); the artwork
 * loads on demand and settles into its still pose after CAST_MOTION_MS of waiting.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { CastMemberView, PlayerView, PublicOption, PublicQuestion } from '../../../../../shared/types.ts';
import { LazyChristmasCast, useCastMotionWindow } from '../../../game-ui/cast/LazyChristmasCast.tsx';
import { useTheme } from '../../../lib/theme.tsx';
import {
  CountdownSplash,
  finishedMessage,
  IconFlame,
  leaderboardFeedback,
  LeaderboardList,
  movementOf,
  outcomeOf,
  outcomeSummary,
  PhoneAnswerButton,
  PhoneAnswerGrid,
  Podium,
  QUESTION_TYPE_HINTS,
  QuestionImage,
  revealFeedback,
  TimerBar,
  TimerRing,
  type FeedbackIcon,
  type FeedbackMessage,
  type FeedbackTone,
  type Movement,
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
// Feedback lines (streak, rank change, chase / lead, encouragement)
// ---------------------------------------------------------------------------

function StrokeIcon({ size = 22, children }: { size?: number; children: ReactNode }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

/** Half-filled circle: "partly right". */
function IconPartial({ size = 48 }: { size?: number }) {
  return (
    <StrokeIcon size={size}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 3.5a8.5 8.5 0 0 0 0 17z" fill="currentColor" stroke="none" />
    </StrokeIcon>
  );
}

/** SVG icon for a feedback line (no emoji). */
function FeedbackGlyph({ icon, size = 22 }: { icon: FeedbackIcon; size?: number }) {
  switch (icon) {
    case 'flame':
      return <IconFlame size={size} />;
    case 'flame-out':
      return <IconFlame size={size} className="opacity-60" />;
    case 'up':
      return (
        <StrokeIcon size={size}>
          <path d="M12 19V5M5.5 11.5L12 5l6.5 6.5" />
        </StrokeIcon>
      );
    case 'down':
      return (
        <StrokeIcon size={size}>
          <path d="M12 5v14M5.5 12.5L12 19l6.5-6.5" />
        </StrokeIcon>
      );
    case 'hold':
      return (
        <StrokeIcon size={size}>
          <path d="M5 9.5h14M5 14.5h14" />
        </StrokeIcon>
      );
    case 'target':
      return (
        <StrokeIcon size={size}>
          <circle cx="12" cy="12" r="8.5" />
          <circle cx="12" cy="12" r="4.5" />
          <circle cx="12" cy="12" r="1" fill="currentColor" />
        </StrokeIcon>
      );
    case 'crown':
      return (
        <StrokeIcon size={size}>
          <path d="M4.5 16.5L3.5 7.5l5 3.5L12 5l3.5 6 5-3.5-1 9z" />
          <path d="M5 19.5h14" />
        </StrokeIcon>
      );
    case 'trophy':
      return <IconTrophy size={size} />;
    default:
      return <IconSparkle size={size} />;
  }
}

const FEEDBACK_TONE: Record<FeedbackTone, { row: string; badge: string; pill: string }> = {
  good: { row: 'bg-good-bright/10 ring-good-bright/30', badge: 'bg-good-bright text-ink', pill: 'bg-good-bright/15 text-good-bright' },
  bad: { row: 'bg-bad-bright/10 ring-bad-bright/30', badge: 'bg-bad-bright text-ink', pill: 'bg-bad-bright/15 text-bad-bright' },
  flare: { row: 'bg-flare/10 ring-flare/30', badge: 'bg-flare text-ink', pill: 'bg-flare/15 text-flare' },
  neutral: { row: 'bg-white/[0.07] ring-white/10', badge: 'bg-stage-700 text-stage-100', pill: 'bg-white/10 text-stage-100' },
};

function FeedbackList({ messages, label, className }: { messages: readonly FeedbackMessage[]; label: string; className?: string }) {
  if (messages.length === 0) return null;
  return (
    <ul aria-label={label} className={cx('flex flex-col gap-2', className)}>
      {messages.map((m) => (
        <li
          key={m.kind}
          data-feedback={m.kind}
          className={cx('flex items-center gap-3 rounded-tile px-3 py-2.5 text-left text-base font-bold leading-snug text-white ring-1 motion-safe:animate-slide-up', FEEDBACK_TONE[m.tone].row)}
        >
          <span className={cx('grid h-9 w-9 shrink-0 place-items-center rounded-full', FEEDBACK_TONE[m.tone].badge)}>
            <FeedbackGlyph icon={m.icon} size={20} />
          </span>
          <span className="min-w-0">{m.text}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Polite live region for the feedback headline. Filled shortly after the screen mounts (a region
 * that appears together with its text is often not read out), after the page's own result
 * announcement.
 */
function FeedbackAnnouncer({ text }: { text: string }) {
  const [said, setSaid] = useState('');
  useEffect(() => {
    const t = window.setTimeout(() => setSaid(text), 400);
    return () => window.clearTimeout(t);
  }, [text]);
  return (
    <p aria-live="polite" className="sr-only">
      {said}
    </p>
  );
}

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------

export function CenteredMessage({
  icon,
  iconTone = 'flare',
  art,
  title,
  children,
  actions,
  className,
}: {
  icon?: ReactNode;
  iconTone?: 'flare' | 'good' | 'bad' | 'muted';
  /** Illustration above the title, shown as is (instead of the round icon badge). */
  art?: ReactNode;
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
      {art ?? (icon ? <span className={cx('grid h-24 w-24 place-items-center rounded-full motion-safe:animate-pop-in', tone)}>{icon}</span> : null)}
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

export function LobbyScreen({ view, cast }: { view: PlayerView; cast?: readonly CastMemberView[] | null }) {
  const { theme } = useTheme();
  const moving = useCastMotionWindow();
  const art =
    theme === 'christmas' && cast && cast.length > 0 ? (
      <div aria-hidden="true" data-cast-layout="lobby-phone" className="pointer-events-none h-[clamp(6.5rem,24dvh,11rem)] w-full max-w-sm">
        <LazyChristmasCast cast={[...cast]} scene="duo" paused={!moving} className="mx-auto h-full w-auto max-w-full" />
      </div>
    ) : undefined;
  return (
    <CenteredMessage icon={<IconCheck size={52} strokeWidth={3} />} iconTone="good" art={art} title="You're in!">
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
        imageUrl={view.question?.imageUrl}
        imageAlt={view.question?.imageAlt}
        imageDisplay={view.question?.imageDisplay}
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
        <QuestionImage
          src={question.imageUrl}
          alt={question.imageAlt}
          display={question.imageDisplay}
          variant="phone"
          context="question"
          className="self-center"
        />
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

/** 'partial' = multi-select partial credit (some correct picks, fewer points). */
export type RevealKind = 'correct' | 'partial' | 'incorrect' | 'none' | 'poll';

export function revealKind(view: PlayerView): RevealKind | null {
  const r = view.result;
  if (!r) return null;
  const outcome = outcomeOf(r, view.question?.scored !== false);
  return outcome === 'no_answer' ? 'none' : outcome;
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
  const summary = outcomeSummary(r, q?.scored !== false);
  const streak = revealFeedback(view);

  const look = {
    correct: { box: 'bg-good-bright text-ink', icon: <IconCheck size={48} strokeWidth={3} /> },
    partial: { box: 'bg-flare text-ink', icon: <IconPartial size={48} /> },
    incorrect: { box: 'bg-bad-bright text-ink', icon: <IconX size={48} strokeWidth={3} /> },
    none: { box: 'bg-stage-700 text-white', icon: <IconClock size={44} /> },
    poll: { box: 'bg-flare text-ink', icon: <IconSparkle size={44} /> },
  }[kind];

  return (
    <div className="flex flex-1 flex-col gap-5 px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-5">
      <div className={cx('flex flex-col items-center gap-2 rounded-sheet px-6 py-7 text-center motion-safe:animate-pop-in', look.box)}>
        <span aria-hidden="true">{look.icon}</span>
        <h1 className="type-display font-extrabold text-[2.75rem] leading-none">{summary.title}</h1>
        {kind === 'poll' ? (
          <p className="text-base font-semibold">{summary.detail}</p>
        ) : (
          <p className="flex items-baseline gap-2 font-semibold">
            <span className="scoreboard text-[2.5rem] leading-none">+{formatNumber(r.pointsAwarded)}</span>
            <span>points</span>
          </p>
        )}
        {kind === 'none' ? <p className="text-base font-medium text-stage-100">{summary.detail}</p> : null}
        {/* Multi-select detail: "1 of 2 correct · 1 wrong pick", "You found all 3 correct answers". */}
        {kind !== 'none' && kind !== 'poll' && summary.detail ? <p className="text-base font-semibold">{summary.detail}</p> : null}
      </div>

      {streak.length > 0 ? (
        <>
          <FeedbackList messages={streak} label="Your streak" />
          <FeedbackAnnouncer text={streak.map((m) => m.text).join(' ')} />
        </>
      ) : null}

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
  // Feedback from the server's facts; without them (older server) the plain movement pill.
  const fb = leaderboardFeedback(view);
  const rankLine = placed ? (fb.rank ?? (view.feedback ? null : m ? movementMessage(m) : null)) : null;
  const lines = [fb.standing, fb.encouragement].filter((x): x is FeedbackMessage => x !== null);
  const headline = [fb.rank?.text, fb.standing?.text].filter(Boolean).join(' ');

  return (
    <div className="flex flex-1 flex-col gap-5 px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-5">
      <div className="flex flex-col items-center gap-2 text-center">
        <p className="text-sm font-bold text-flare">
          After question {view.questionIndex + 1} of {view.totalQuestions}
        </p>
        <h1 className="type-display font-extrabold text-[2.75rem] leading-none text-white">
          {placed && me.rank !== null ? `You're ${formatOrdinal(me.rank)}` : 'Leaderboard'}
        </h1>
        {rankLine ? <MovementPill message={rankLine} /> : null}
        <p className="text-lg text-stage-200">
          <span className="scoreboard text-2xl text-white">{formatNumber(me.score)}</span> points
          {gained > 0 ? <span className="text-good-bright"> · +{formatNumber(gained)} this round</span> : null}
        </p>
      </div>
      <FeedbackList messages={lines} label="How you're doing" />
      {headline ? <FeedbackAnnouncer text={headline} /> : null}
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

/** Plain movement line for views without feedback facts. */
function movementMessage({ kind, places }: Movement): FeedbackMessage {
  switch (kind) {
    case 'up':
      return { kind: 'rank', text: `Up ${pluralize(places, 'place')}`, icon: 'up', tone: 'good' };
    case 'down':
      return { kind: 'rank', text: `Down ${pluralize(places, 'place')}`, icon: 'down', tone: 'bad' };
    case 'new':
      return { kind: 'rank', text: 'On the board!', icon: 'sparkle', tone: 'neutral' };
    default:
      return { kind: 'rank', text: 'Holding steady', icon: 'hold', tone: 'neutral' };
  }
}

/** Rank change under "You're 3rd": "You climbed 2 places!", "You dropped 1 place.", "Holding strong at 2nd place!" */
function MovementPill({ message }: { message: FeedbackMessage }) {
  return (
    <p data-feedback={message.kind} className={cx('inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-base font-bold', FEEDBACK_TONE[message.tone].pill)}>
      <FeedbackGlyph icon={message.icon} size={18} />
      {message.text}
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
  const extra = finishedMessage(view);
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
      {extra ? <FeedbackList messages={[extra]} label="Your game" className="relative z-10 w-full max-w-sm" /> : null}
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
