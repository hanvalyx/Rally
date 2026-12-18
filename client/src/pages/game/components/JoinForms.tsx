/**
 * Pre-game phone screens: PIN entry, nickname, and "can't join" states.
 * Mobile-first and one-handed: big inputs, the main button at the bottom of the
 * column within thumb reach, numeric keypad for the PIN.
 *
 * Christmas theme: JoinCastStage puts the host's two cast characters (game-ui/cast) around the PIN
 * and nickname forms — as a pair above the form on phones and tablets, one on each side of it from
 * 1024px up — with a row of presents under everything. It is pure layout: the characters live in their
 * own rows/columns, so they can never cover the inputs or the button at any size, and short screens
 * (≤ 600px tall) drop the decorations instead of squeezing the form. Everything decorative is
 * aria-hidden and ignores pointer events. The artwork chunk loads on demand (LazyChristmasCast), and
 * the characters settle into their still pose after CAST_MOTION_MS. The classic theme never renders it.
 */
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { CastMemberView, CastSlot } from '../../../../../shared/cast.ts';
import { LIMITS, PIN_LENGTH } from '../../../../../shared/constants.ts';
import { nicknameSchema, pinSchema } from '../../../../../shared/validation.ts';
import { LazyChristmasCast, useCastMotionWindow } from '../../../game-ui/cast/LazyChristmasCast.tsx';
import { Gift, GIFT_COLOURS, type GiftColours } from '../../../game-ui/cast/parts.tsx';
import { Button, cx, ErrorState, formatPin, IconAlert, IconArrowLeft, IconLock, IconRefresh, IconStop, Logo, TextField } from '../../../ui/index.ts';
import { CenteredMessage } from './PlayerScreens.tsx';

/** Header used by every pre-game screen. */
export function JoinHeader({ right }: { right?: ReactNode }) {
  return (
    <header className="flex min-h-14 items-center justify-between gap-3 px-4 pt-[max(0.75rem,env(safe-area-inset-top))]">
      <Logo size="sm" to="/" />
      {right}
    </header>
  );
}

// ---------------------------------------------------------------------------
// Christmas cast around the join forms
// ---------------------------------------------------------------------------

/** Hidden on screens too short to spare room for decorations (landscape phones, tiny windows). */
const SHORT_SCREEN_HIDDEN = '[@media(max-height:600px)]:hidden';

/**
 * Christmas join layout around a join form (render only in the Christmas theme). `cast` is the
 * host's cast once the PIN is known (JoinLookup.cast), else DEFAULT_CAST (cartoon faces).
 *
 *   < 1024px  the pair, side by side, in a row above the form (height follows the free space:
 *             clamp(5.5rem, 100dvh − 33rem, 15rem), up to 20rem on tablets, so a 640px-tall phone
 *             still shows the whole form); the form keeps its 28rem column, centred
 *   ≥ 1024px  form in the middle column (28rem, like before), one character standing in each side
 *             column (only there are the side columns wide enough for a full-size character)
 *   always    a slim row of presents at the very bottom, below the form's button
 */
export function JoinCastStage({ cast, children }: { cast: readonly CastMemberView[]; children: ReactNode }) {
  const members = [...cast];
  // A fresh 30 s of motion when the host's faces replace the cartoon ones.
  const moving = useCastMotionWindow(members.map((m) => m.headUrl ?? '').join('|'));
  return (
    <div data-cast-layout="join" className="flex flex-1 flex-col">
      <div
        aria-hidden="true"
        data-cast-strip=""
        className={cx(
          'pointer-events-none flex h-[clamp(5.5rem,100dvh_-_33rem,15rem)] shrink-0 justify-center px-5 pt-3 md:h-[clamp(5.5rem,100dvh_-_33rem,20rem)] lg:hidden',
          SHORT_SCREEN_HIDDEN,
        )}
      >
        <LazyChristmasCast cast={members} scene="duo" paused={!moving} className="h-full w-auto max-w-full" />
      </div>
      <div className="flex flex-1 flex-col lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,28rem)_minmax(0,1fr)]">
        <CastBeside cast={members} slot={1} paused={!moving} />
        <div className="mx-auto flex w-full min-w-0 max-w-md flex-1 flex-col lg:max-w-none">{children}</div>
        <CastBeside cast={members} slot={2} paused={!moving} />
      </div>
      <GiftRow />
    </div>
  );
}

/** One character standing next to the form (wide screens only). */
function CastBeside({ cast, slot, paused }: { cast: CastMemberView[]; slot: CastSlot; paused: boolean }) {
  return (
    <div
      aria-hidden="true"
      data-cast-side={slot}
      className={cx('pointer-events-none hidden min-w-0 items-end justify-center px-2 pb-6 lg:flex', SHORT_SCREEN_HIDDEN)}
    >
      <LazyChristmasCast cast={cast} scene="duo" only={slot} paused={paused} className="h-[clamp(10rem,32vh,18rem)] w-auto max-w-full" />
    </div>
  );
}

// Presents ------------------------------------------------------------------

interface GiftSpec {
  x: number;
  w: number;
  h: number;
  colours: GiftColours;
  /** CSS animation for the gift (motion-safe only), with its delay. */
  motion?: { className: string; delay: string };
}

/** Presents stand on this line of the pile's art box. */
const PILE_FLOOR = 56;

const GIFTS_LEFT: GiftSpec[] = [
  { x: 6, w: 42, h: 34, colours: GIFT_COLOURS.red, motion: { className: 'motion-safe:animate-bob', delay: '-0.4s' } },
  { x: 51, w: 29, h: 44, colours: GIFT_COLOURS.green },
  { x: 84, w: 27, h: 23, colours: GIFT_COLOURS.gold, motion: { className: 'motion-safe:animate-bob', delay: '-1.9s' } },
];

const GIFTS_RIGHT: GiftSpec[] = [
  { x: 8, w: 28, h: 25, colours: GIFT_COLOURS.snow, motion: { className: 'motion-safe:animate-bob', delay: '-1.2s' } },
  { x: 39, w: 31, h: 40, colours: GIFT_COLOURS.red },
  { x: 73, w: 40, h: 30, colours: GIFT_COLOURS.green, motion: { className: 'motion-safe:animate-bob', delay: '-2.6s' } },
];

/** A little pile of presents (the cast artwork's own glossy Gift) on a snow drift. */
function GiftPile({ gifts, className }: { gifts: GiftSpec[]; className?: string }) {
  return (
    <svg viewBox="0 -4 120 68" focusable="false" className={cx('h-full w-auto overflow-visible', className)}>
      <path d="M-4 64C10 52 30 54 60 54C90 54 110 52 124 64Z" fill="#f4fbff" opacity="0.92" />
      {gifts.map((g) => (
        <g key={g.x} className={cx('[transform-box:fill-box] origin-bottom', g.motion?.className)} style={g.motion ? { animationDelay: g.motion.delay } : undefined}>
          <Gift x={g.x} y={PILE_FLOOR - g.h} w={g.w} h={g.h} colours={g.colours} line={2.4} />
        </g>
      ))}
      <path d="M6 64C20 57 40 58 60 58C80 58 100 57 114 64Z" fill="#ffffff" />
    </svg>
  );
}

/** Presents in two little piles on a snow drift, under the form (decorative). */
function GiftRow() {
  return (
    <div
      aria-hidden="true"
      data-cast-gifts=""
      className={cx('pointer-events-none flex h-11 shrink-0 items-end justify-between gap-4 px-3 md:h-16', SHORT_SCREEN_HIDDEN)}
    >
      <GiftPile gifts={GIFTS_LEFT} />
      <GiftPile gifts={GIFTS_RIGHT} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// PIN
// ---------------------------------------------------------------------------

export function PinEntryForm({ initialPin = '', initialError = null, onSubmit }: { initialPin?: string; initialError?: string | null; onSubmit: (pin: string) => void }) {
  const [pin, setPin] = useState(initialPin);
  const [error, setError] = useState<string | null>(initialError);
  const inputRef = useRef<HTMLInputElement>(null);
  const errorId = useId();

  function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = pinSchema.safeParse(pin);
    if (!parsed.success) {
      setError(pin.length === 0 ? 'Enter the game PIN shown on the big screen' : 'The PIN has 6 digits');
      inputRef.current?.focus();
      return;
    }
    onSubmit(parsed.data);
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-1 flex-col gap-6 px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-6">
      <div className="flex flex-col gap-3">
        <h1 className="type-display font-extrabold text-[2.75rem] leading-none text-white">Join a game</h1>
        <p className="text-lg text-stage-200">Enter the 6-digit PIN shown on the big screen. No account needed.</p>
      </div>
      <div className="flex flex-col gap-2">
        <label htmlFor="join-pin" className="text-sm font-semibold text-stage-100">
          Game PIN
        </label>
        <input
          ref={inputRef}
          id="join-pin"
          name="pin"
          value={pin}
          onChange={(e) => {
            setPin(e.target.value.replace(/\D/g, '').slice(0, PIN_LENGTH));
            if (error) setError(null);
          }}
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="off"
          enterKeyHint="go"
          maxLength={PIN_LENGTH}
          placeholder="000000"
          autoFocus
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          className={cx(
            'scoreboard h-20 w-full min-w-0 rounded-tile border-2 bg-stage-950/70 px-5 text-center text-5xl tracking-[0.28em] text-white',
            'placeholder:text-stage-400 focus:border-flare',
            error ? 'border-bad-bright' : 'border-stage-500 hover:border-stage-300',
          )}
        />
        {error ? (
          <p id={errorId} role="alert" className="flex items-center gap-2 text-base font-semibold text-bad-bright">
            <IconAlert size={18} />
            {error}
          </p>
        ) : null}
      </div>
      <Button type="submit" variant="primary" size="xl" fullWidth className="mt-auto">
        Continue
      </Button>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Nickname
// ---------------------------------------------------------------------------

export interface NicknameFormProps {
  pin: string;
  quizTitle: string;
  /** e.g. "Your spot in this game expired — join again." */
  notice?: string | null;
  submitting: boolean;
  /** Socket not connected yet: the button waits. */
  connecting: boolean;
  /** Server error for the nickname field (nickname_taken, invalid). */
  fieldError?: string | null;
  /** Any other error (rate limit, timeout…). */
  formError?: string | null;
  onSubmit: (nickname: string) => void;
}

export function NicknameForm({ pin, quizTitle, notice, submitting, connecting, fieldError, formError, onSubmit }: NicknameFormProps) {
  const [nickname, setNickname] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const error = localError ?? fieldError ?? null;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (submitting || connecting) return;
    const parsed = nicknameSchema.safeParse(nickname);
    if (!parsed.success) {
      setLocalError(nickname.trim().length === 0 ? 'Pick a nickname so others can see you on the leaderboard' : (parsed.error.issues[0]?.message ?? 'Try a different nickname'));
      inputRef.current?.focus();
      return;
    }
    setLocalError(null);
    onSubmit(parsed.data);
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-1 flex-col gap-6 px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-6">
      <div className="flex flex-col gap-2">
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm font-semibold text-stage-200">
          PIN <span className="scoreboard text-xl text-flare">{formatPin(pin)}</span>
        </p>
        <h1 className="type-display font-extrabold text-[2.5rem] leading-none text-white">{quizTitle || 'Live quiz'}</h1>
      </div>
      {notice ? (
        <p role="status" className="rounded-control bg-flare/15 px-4 py-3 text-base font-semibold text-flare ring-1 ring-flare/40">
          {notice}
        </p>
      ) : null}
      <TextField
        ref={inputRef}
        label="Your nickname"
        hint={`${LIMITS.nicknameMin}–${LIMITS.nicknameMax} characters: letters, numbers, spaces and simple punctuation`}
        error={error}
        size="lg"
        value={nickname}
        onChange={(e) => {
          setNickname(e.target.value);
          if (localError) setLocalError(null);
        }}
        maxLength={LIMITS.nicknameMax}
        showCount
        autoComplete="nickname"
        autoCapitalize="words"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="go"
        autoFocus
      />
      {formError ? <ErrorState variant="inline" title="Couldn't join" message={formError} /> : null}
      <Button
        type="submit"
        variant="primary"
        size="xl"
        fullWidth
        className="mt-auto"
        loading={submitting || connecting}
        loadingText={connecting ? 'Connecting…' : 'Joining…'}
      >
        Join game
      </Button>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Can't join
// ---------------------------------------------------------------------------

export type JoinProblem = 'not_found' | 'locked' | 'ended' | 'error';

export function JoinProblemScreen({ reason, message, pin, onRetry }: { reason: JoinProblem; message?: string; pin: string; onRetry: () => void }) {
  const changePin = (
    <Button to="/join" variant={reason === 'error' ? 'secondary' : 'primary'} size="lg" fullWidth icon={<IconArrowLeft size={18} />}>
      Enter a different PIN
    </Button>
  );
  if (reason === 'not_found') {
    return (
      <CenteredMessage icon={<IconAlert size={44} />} iconTone="muted" title="Game not found" actions={changePin}>
        <p>
          No game is running with PIN <span className="scoreboard text-white">{formatPin(pin)}</span>. Check the big screen and try again.
        </p>
      </CenteredMessage>
    );
  }
  if (reason === 'locked') {
    return (
      <CenteredMessage
        icon={<IconLock size={44} />}
        title="Joining is locked"
        actions={
          <>
            <Button variant="primary" size="lg" fullWidth icon={<IconRefresh size={18} />} onClick={onRetry}>
              Try again
            </Button>
            {changePin}
          </>
        }
      >
        <p>{message || 'The host has closed this game to new players. Ask them to unlock joining, then try again.'}</p>
      </CenteredMessage>
    );
  }
  if (reason === 'ended') {
    return (
      <CenteredMessage icon={<IconStop size={40} />} iconTone="muted" title="This game has ended" actions={changePin}>
        <p>{message || 'You can join the next one when the host starts it.'}</p>
      </CenteredMessage>
    );
  }
  return (
    <CenteredMessage
      icon={<IconAlert size={44} />}
      iconTone="bad"
      title="Couldn't reach the game"
      actions={
        <>
          <Button variant="primary" size="lg" fullWidth icon={<IconRefresh size={18} />} onClick={onRetry}>
            Try again
          </Button>
          {changePin}
        </>
      }
    >
      <p>{message || 'Check your connection and try again.'}</p>
    </CenteredMessage>
  );
}
