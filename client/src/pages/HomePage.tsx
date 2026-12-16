/**
 * Home: two paths. Players type the PIN from the big screen (→ /join/:pin);
 * hosts go to their quizzes (→ /dashboard, or sign in first).
 * The decorative hero follows the viewer's theme (useTheme().theme):
 *  - classic: the six answer tiles in a loose, slightly tilted grid ("Running the event?").
 *  - christmas: snow and string lights (from StageBackground), a greeting, and Rally's cartoon
 *    Santa winking from a wreath of the six festive answer tiles ("Ho-ho-hosting a quiz?").
 * All of that is decorative and aria-hidden; the PIN form and the host link behave the same in
 * both. (The home page never shows a host's Santa-mode photo: that stays on the host's projector
 * screens.)
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { PIN_LENGTH } from '../../../shared/constants.ts';
import { pinSchema } from '../../../shared/validation.ts';
import { useAuth } from '../lib/auth.tsx';
import { useTheme } from '../lib/theme.tsx';
import { HollySprig } from '../game-ui/Festive.tsx';
import { SantaHost } from '../game-ui/SantaHost.tsx';
import { StageBackground } from '../game-ui/StageBackground.tsx';
import { OPTION_STYLES_BY_THEME, type OptionStyle } from '../game-ui/options.ts';
import { Button } from '../ui/Button.tsx';
import { Logo } from '../ui/Logo.tsx';
import { cx } from '../ui/cx.ts';
import { IconAlert, IconSparkle } from '../ui/icons.tsx';

// Classic: loose, slightly tilted arrangement of the six answer tiles (decorative).
const TILE_TILT = ['-rotate-6', 'rotate-3', '-rotate-2', 'rotate-6', '-rotate-3', 'rotate-2'] as const;
const TILE_OFFSET = ['translate-y-6', '', 'translate-y-10', '-translate-y-2', 'translate-y-4', '-translate-y-6'] as const;

/*
 * Christmas: the six answer tiles hang like ornaments on a wreath around Santa (decorative). Centres sit
 * on a circle of radius 38% of the box, every 60° from 330° (A top-left, then clockwise), which
 * leaves the top free for a sparkle and the bottom for a holly "bow".
 */
const WREATH = [
  { left: '31%', top: '17.1%', tilt: '-rotate-6' },
  { left: '69%', top: '17.1%', tilt: 'rotate-6' },
  { left: '88%', top: '50%', tilt: '-rotate-3' },
  { left: '69%', top: '82.9%', tilt: 'rotate-3' },
  { left: '31%', top: '82.9%', tilt: '-rotate-3' },
  { left: '12%', top: '50%', tilt: 'rotate-3' },
] as const;

export default function HomePage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { theme } = useTheme();
  const festive = theme === 'christmas';
  const tiles = OPTION_STYLES_BY_THEME[festive ? 'christmas' : 'classic'];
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
              {festive ? (
                <p className="inline-flex w-fit items-center gap-2 rounded-full bg-flare/15 px-4 py-1.5 text-base font-bold text-flare ring-2 ring-flare/30">
                  <IconSparkle size={18} />
                  Merry Quizmas!
                </p>
              ) : null}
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

          {festive ? <ChristmasWreath tiles={tiles} /> : <ClassicTiles tiles={tiles} />}
        </section>

        <section
          aria-labelledby="host-heading"
          className={
            festive
              ? 'relative flex flex-col gap-5 rounded-sheet bg-stage-800/80 p-6 ring-[3px] ring-flare/20 sm:flex-row sm:items-center sm:justify-between sm:p-8'
              : 'flex flex-col gap-5 rounded-sheet bg-stage-800/80 p-6 ring-1 ring-white/10 sm:flex-row sm:items-center sm:justify-between sm:p-8'
          }
        >
          {festive ? <HollySprig flip className="absolute -right-3 -top-4 h-auto w-12 sm:w-14" /> : null}
          <div className="flex max-w-xl flex-col gap-2">
            <h2 id="host-heading" className="text-2xl font-bold text-white sm:text-[1.75rem]">
              {festive ? 'Ho-ho-hosting a quiz?' : 'Running the event?'}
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

interface HeroTilesProps {
  tiles: readonly OptionStyle[];
}

/** Classic hero: the six answer shapes, Rally's signature, shown once with a staggered entrance. */
function ClassicTiles({ tiles }: HeroTilesProps) {
  return (
    <ul aria-hidden="true" className="mx-auto grid w-full max-w-sm grid-cols-3 gap-4 sm:max-w-md lg:max-w-none">
      {tiles.map((s, i) => (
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
  );
}

/** Christmas hero: cartoon Santa in a wreath of the six answer tiles, with a staggered entrance. */
function ChristmasWreath({ tiles }: HeroTilesProps) {
  return (
    <div aria-hidden="true" className="relative mx-auto aspect-square w-full max-w-[20rem] sm:max-w-[26rem] lg:max-w-[30rem]">
      <div className="absolute inset-[12%] rounded-full border-[10px] border-good/45" />
      <div className="absolute inset-[17%] rounded-full border-2 border-dashed border-flare/30" />
      <IconSparkle size={30} className="absolute left-1/2 top-[9%] -translate-x-1/2 -translate-y-1/2 text-flare" />
      <ul>
        {tiles.map((s, i) => (
          <li
            key={s.letter}
            className="absolute w-[24%] -translate-x-1/2 -translate-y-1/2"
            style={{ left: WREATH[i].left, top: WREATH[i].top }}
          >
            <div className="motion-safe:animate-pop-in" style={{ animationDelay: `${120 + i * 90}ms` }}>
              <div
                className={cx(
                  'flex aspect-square flex-col items-center justify-center gap-0.5 rounded-[1.5rem] shadow-tile',
                  s.tile,
                  WREATH[i].tilt,
                )}
              >
                <s.Icon size={44} className="h-[44%] w-[44%]" />
                <span className="scoreboard text-xl leading-none sm:text-2xl lg:text-3xl">{s.letter}</span>
              </div>
            </div>
          </li>
        ))}
      </ul>
      <HollySprig className="absolute left-1/2 top-[88%] h-auto w-[22%] -translate-x-1/2 -translate-y-1/2" />
      {/* 42% square: the hat clears tiles A/B, the pom-pom clears C, the beard clears D/E. */}
      <div
        className="festive-pop absolute left-1/2 top-[48%] aspect-square w-[42%] -translate-x-1/2 -translate-y-1/2"
        style={{ animationDelay: '500ms' }}
      >
        <SantaHost mood="lobby" size="100%" bubble="none" className="absolute inset-0 justify-center" />
      </div>
    </div>
  );
}
