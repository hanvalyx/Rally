/** 404 for unknown client routes. Points players to the PIN entry and hosts to their quizzes. */
import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { useAuth } from '../lib/auth.tsx';
import { StageBackground } from '../game-ui/StageBackground.tsx';
import { optionStyle } from '../game-ui/options.ts';
import { Button } from '../ui/Button.tsx';
import { Logo } from '../ui/Logo.tsx';

export default function NotFoundPage() {
  const { user } = useAuth();
  const location = useLocation();
  const moon = optionStyle(3);

  useEffect(() => {
    document.title = 'Page not found — Rally';
  }, []);

  return (
    <StageBackground className="flex flex-col">
      <header className="mx-auto w-full max-w-5xl px-5 pt-5 sm:px-8 sm:pt-7">
        <Logo to="/" size="md" />
      </header>
      <main id="main" className="mx-auto flex w-full max-w-5xl flex-1 flex-col justify-center gap-8 px-5 py-16 sm:px-8">
        <span aria-hidden="true" className={`flex h-20 w-20 -rotate-6 items-center justify-center rounded-[1.5rem] shadow-tile ${moon.tile}`}>
          <moon.Icon size={44} />
        </span>
        <div className="flex max-w-2xl flex-col gap-4">
          <h1 className="type-display font-extrabold text-[clamp(2.5rem,1.5rem+4vw,4.5rem)] leading-[1] text-white">We couldn’t find that page</h1>
          <p className="text-lg text-stage-200">
            Nothing lives at <code className="rounded bg-white/10 px-1.5 py-0.5 font-sans text-stage-50">{location.pathname}</code>. The link may be
            mistyped or out of date. If you’re joining a game, enter the PIN from the big screen on the home page.
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Button to="/" variant="primary" size="lg">
            Enter a game PIN
          </Button>
          <Button to={user ? '/dashboard' : '/login'} variant="secondary" size="lg">
            {user ? 'Go to my quizzes' : 'Sign in to host'}
          </Button>
        </div>
      </main>
    </StageBackground>
  );
}
