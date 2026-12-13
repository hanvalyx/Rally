/**
 * Home: two paths. Players type the PIN from the big screen (→ /join/:pin);
 * hosts go to their quizzes (→ /dashboard, or sign in first).
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { PIN_LENGTH } from '../../../shared/constants.ts';
import { pinSchema } from '../../../shared/validation.ts';
import { useAuth } from '../lib/auth.tsx';
import { StageBackground } from '../game-ui/StageBackground.tsx';
import { OPTION_STYLES } from '../game-ui/options.ts';
import { Button } from '../ui/Button.tsx';
import { Logo } from '../ui/Logo.tsx';
import { cx } from '../ui/cx.ts';
import { IconAlert } from '../ui/icons.tsx';

// Loose, slightly tilted arrangement of the six answer tiles (decorative).
const TILE_TILT = ['-rotate-6', 'rotate-3', '-rotate-2', 'rotate-6', '-rotate-3', 'rotate-2'] as const;
const TILE_OFFSET = ['translate-y-6', '', 'translate-y-10', '-translate-y-2', 'translate-y-4', '-translate-y-6'] as const;

export default function HomePage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.title = 'Rally — join a live quiz';
  }, []);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const parsed = pinSchema.safeParse(pin);
    if (!parsed.success) {
      setError(pin.length === 0 ? 'Enter the game PIN shown on the big screen' : (parsed.error.issues[0]?.message ?? 'PIN must be 6 digits'));
      inputRef.current?.focus();
      return;
    }
    navigate(`/join/${parsed.data}`);
  }

  const hostTarget = user ? '/dashboard' : `/login?next=${encodeURIComponent('/dashboard')}`;

  return (
    <StageBackground className="flex flex-col">
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-5 pt-5 sm:px-8 sm:pt-7">
        <Logo to="/" size="md" />
        {user ? (
          <Button to="/dashboard" variant="ghost" size="sm">
            My quizzes
          </Button>
        ) : (
          <Button to="/login" variant="ghost" size="sm">
            Sign in
          </Button>
        )}
      </header>

      <main id="main" className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-5 pb-10 sm:px-8">
        <section
          aria-labelledby="join-heading"
          className="grid flex-1 items-center gap-12 py-12 sm:py-16 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:gap-16"
        >
          <div className="flex flex-col gap-8">
            <div className="flex flex-col gap-4">
              <h1 id="join-heading" className="type-display font-extrabold text-[clamp(3rem,1.6rem+5.2vw,6.25rem)] leading-[0.95] text-white">
                Got a game PIN?
              </h1>
              <p className="max-w-[34ch] text-lg text-stage-200 sm:text-xl">
                Enter the six digits shown on the big screen to join. No account needed.
              </p>
            </div>

            <form onSubmit={onSubmit} noValidate className="flex max-w-xl flex-col gap-3">
              <label htmlFor="home-pin" className="text-sm font-semibold text-stage-100">
                Game PIN
              </label>
              <div className="flex flex-col gap-3 sm:flex-row">
                <input
                  ref={inputRef}
                  id="home-pin"
                  name="pin"
                  value={pin}
                  onChange={(e) => {
                    setPin(e.target.value.replace(/\D/g, '').slice(0, PIN_LENGTH));
                    if (error) setError(null);
                  }}
                  inputMode="numeric"
                  autoComplete="off"
                  pattern="[0-9]*"
                  maxLength={PIN_LENGTH}
                  placeholder="000000"
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? 'home-pin-error' : undefined}
                  className={cx(
                    'scoreboard h-20 w-full min-w-0 rounded-tile border-2 bg-stage-950/70 px-5 text-center text-5xl tracking-[0.28em] text-white',
                    'placeholder:text-stage-400 focus:border-flare sm:flex-1 sm:text-left',
                    error ? 'border-bad-bright' : 'border-stage-500 hover:border-stage-300',
                  )}
                />
                <Button type="submit" variant="primary" size="xl" className="h-20! sm:px-10!">
                  Join game
                </Button>
              </div>
              {error ? (
                <p id="home-pin-error" role="alert" className="flex items-center gap-2 text-base font-semibold text-bad-bright">
                  <IconAlert size={18} />
                  {error}
                </p>
              ) : null}
            </form>
          </div>

          {/* The six answer shapes: Rally's signature, shown once with a staggered entrance. */}
          <ul aria-hidden="true" className="mx-auto grid w-full max-w-sm grid-cols-3 gap-4 sm:max-w-md lg:max-w-none">
            {OPTION_STYLES.map((s, i) => (
              <li
                key={s.letter}
                className={cx(TILE_OFFSET[i], 'motion-safe:animate-pop-in')}
                style={{ animationDelay: `${120 + i * 90}ms` }}
              >
                <div
                  className={cx(
                    'flex aspect-square flex-col items-center justify-center gap-1 rounded-[1.5rem] shadow-tile',
                    s.tile,
                    TILE_TILT[i],
                  )}
                >
                  <s.Icon size={56} />
                  <span className="scoreboard text-3xl leading-none">{s.letter}</span>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section
          aria-labelledby="host-heading"
          className="flex flex-col gap-5 rounded-sheet bg-stage-800/80 p-6 ring-1 ring-white/10 sm:flex-row sm:items-center sm:justify-between sm:p-8"
        >
          <div className="flex max-w-xl flex-col gap-2">
            <h2 id="host-heading" className="text-2xl font-bold text-white sm:text-[1.75rem]">
              Running the event?
            </h2>
            <p className="text-base text-stage-200 sm:text-lg">
              Write a quiz with your team, then host it live on a projector while everyone answers on their phones.
            </p>
          </div>
          <Button to={hostTarget} variant="secondary" size="lg" className="shrink-0">
            Host or create a quiz
          </Button>
        </section>
      </main>
    </StageBackground>
  );
}
