/**
 * Pre-game phone screens: PIN entry, nickname, and "can't join" states.
 * Mobile-first and one-handed: big inputs, the main button at the bottom of the
 * column within thumb reach, numeric keypad for the PIN.
 */
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { LIMITS, PIN_LENGTH } from '../../../../../shared/constants.ts';
import { nicknameSchema, pinSchema } from '../../../../../shared/validation.ts';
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
