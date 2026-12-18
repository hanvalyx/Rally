/**
 * JoinBanner — how to join, legible from the back of the room: the join address,
 * the PIN as giant scoreboard digits, and a QR code on a white card (quiet zone).
 * 'full' for the lobby, 'compact' as a strip during the game for late joiners.
 *
 * Classic theme: the original plain panel (no mascot, no frame).
 * Christmas theme (useTheme().theme): the full banner gets a stitched gold frame with holly in two
 * corners, and Santa (SantaHost, mood "lobby") winks at the room from the end of the player-count
 * row with a speech bubble of silly one-liners on his left, toward the text. By default that is
 * Rally's drawn cartoon Santa (decorative); in Santa mode, pass `santaPhoto` (useSantaPhoto(),
 * host + projector screens only, never phones) and the host's own photo becomes Santa's face.
 * Santa is too big for the slot beside the PIN, so the row grows taller instead; the PIN, address
 * and QR code keep their sizes. The compact strip is the same in both themes.
 * `mascot={false}` leaves Santa out (the lobby does this while the Christmas cast's sleigh band is
 * shown above the banner); the rest of the festive banner is unchanged.
 */
import { cx } from '../ui/cx.ts';
import { formatPin, pluralize } from '../ui/format.ts';
import { IconLock, IconUsers } from '../ui/icons.tsx';
import { isSantaDataUrl, type SantaPhoto } from '../lib/santaPhoto.ts';
import { useTheme } from '../lib/theme.tsx';
import { HollySprig } from './Festive.tsx';
import { SantaHost } from './SantaHost.tsx';

export interface JoinBannerProps {
  pin: string;
  /** Absolute join URL from the server (StageView.joinUrl), e.g. https://host/join/482913. */
  joinUrl: string;
  /** QR image URL, e.g. `/api/sessions/${sessionId}/qr.svg`. */
  qrSrc?: string | null;
  quizTitle?: string;
  playerCount?: number;
  /** Joining locked by the host. */
  locked?: boolean;
  layout?: 'full' | 'compact';
  /**
   * Santa mode photo from this browser (useSantaPhoto()). When set, the full banner's Santa wears
   * the host's face instead of the cartoon one (Christmas theme only; ignored in classic). Pass it
   * only on host/projector screens (never on players' phones).
   */
  santaPhoto?: SantaPhoto | null;
  /**
   * Christmas theme: show Santa in the player-count row (default true). The lobby passes false
   * while the Christmas cast's sleigh band is on screen, so the projector shows one set of
   * characters, not three; the holly, stitched frame, PIN, address and QR code stay the same.
   */
  mascot?: boolean;
  className?: string;
}

/** "https://rally.example.com:5173/join/482913" → "rally.example.com:5173/join" */
export function joinAddress(joinUrl: string): string {
  try {
    const u = new URL(joinUrl, typeof window !== 'undefined' ? window.location.origin : 'http://localhost');
    return `${u.host}/join`;
  } catch {
    return joinUrl.replace(/^https?:\/\//, '').replace(/\/\d+$/, '');
  }
}

export function JoinBanner({ pin, joinUrl, qrSrc, quizTitle, playerCount, locked, layout = 'full', santaPhoto, mascot = true, className }: JoinBannerProps) {
  const { theme } = useTheme();
  const festive = theme === 'christmas';
  const address = joinAddress(joinUrl);
  const santa = festive && santaPhoto && isSantaDataUrl(santaPhoto.dataUrl) ? santaPhoto : null;
  const spokenPin = pin.split('').join(' ');

  if (layout === 'compact') {
    return (
      <div className={cx('flex flex-wrap items-center gap-x-6 gap-y-2 rounded-tile bg-stage-800/90 px-5 py-3 ring-1 ring-white/10', className)}>
        <p className="text-lg text-stage-200">
          Join at <span className="font-bold text-white">{address}</span>
        </p>
        <p className="flex items-baseline gap-3 text-lg text-stage-200">
          PIN
          <span className="scoreboard text-4xl leading-none text-flare" aria-hidden="true">
            {formatPin(pin)}
          </span>
          <span className="sr-only">{spokenPin}</span>
        </p>
        {locked ? (
          <span className="inline-flex items-center gap-1.5 text-base font-semibold text-stage-100">
            <IconLock size={18} /> Joining locked
          </span>
        ) : null}
      </div>
    );
  }

  return (
    <section
      aria-label="How to join"
      className={cx(
        festive
          ? 'festive-stitch relative grid items-center gap-8 rounded-sheet bg-stage-800/85 p-6 ring-[3px] ring-flare/25 sm:p-10 lg:grid-cols-[1fr_auto] lg:gap-14'
          : 'grid items-center gap-8 rounded-sheet bg-stage-800/85 p-6 ring-1 ring-white/10 sm:p-10 lg:grid-cols-[1fr_auto] lg:gap-14',
        className,
      )}
    >
      {festive ? (
        <>
          {/* Festive frame corners (kept within the panel padding so they never touch content). */}
          <HollySprig className="absolute -left-2.5 -top-3 h-auto w-[clamp(2.75rem,1.5rem+2.5vw,4.5rem)]" />
          <HollySprig flip className="absolute -bottom-3 -right-2.5 h-auto w-[clamp(2.75rem,1.5rem+2.5vw,4.5rem)]" />
        </>
      ) : null}
      <div className="flex min-w-0 flex-col gap-6">
        {quizTitle ? <h1 className="type-display font-extrabold text-[clamp(1.75rem,1rem+1.8vw,3.25rem)] leading-tight text-white">{quizTitle}</h1> : null}
        <div className="flex flex-col gap-1">
          <p className="text-[clamp(1.125rem,0.8rem+0.8vw,1.75rem)] text-stage-200">On your phone, go to</p>
          <p className="break-all text-[clamp(1.5rem,0.9rem+1.6vw,3rem)] font-bold leading-tight text-white">{address}</p>
        </div>
        <div className="flex flex-col gap-2">
          <p className="text-[clamp(1.125rem,0.8rem+0.8vw,1.75rem)] text-stage-200">and enter the game PIN</p>
          <p className="scoreboard text-pin text-flare">
            <span aria-hidden="true">{formatPin(pin)}</span>
            <span className="sr-only">Game PIN {spokenPin}</span>
          </p>
        </div>
        <div className={festive ? 'flex flex-wrap items-center gap-x-6 gap-y-3' : 'flex flex-wrap items-center gap-4'}>
          {playerCount !== undefined ? (
            <p className="inline-flex items-center gap-2 text-xl font-semibold text-white" aria-live="polite">
              <IconUsers size={24} className="text-stage-200" />
              {pluralize(playerCount, 'player')} joined
            </p>
          ) : null}
          {locked ? (
            <p className="inline-flex items-center gap-2 rounded-full bg-white/10 px-4 py-2 text-lg font-semibold text-white">
              <IconLock size={20} /> Joining is locked
            </p>
          ) : null}
          {festive && mascot ? (
            <SantaHost
              photo={santa?.dataUrl}
              adjust={santa?.adjust}
              mood="lobby"
              size="clamp(7.5rem, 3rem + 6vw, 12rem)"
              bubble="left"
              className="ml-auto"
            />
          ) : null}
        </div>
      </div>
      {qrSrc ? (
        <figure className="flex flex-col items-center gap-3 justify-self-center">
          <div className="rounded-card bg-white p-4 shadow-pop">
            <img
              src={qrSrc}
              alt={`QR code that opens ${address} with PIN ${pin}`}
              className="h-[clamp(11rem,8rem+10vw,20rem)] w-[clamp(11rem,8rem+10vw,20rem)]"
            />
          </div>
          <figcaption className="text-lg font-semibold text-stage-200">Scan to join</figcaption>
        </figure>
      ) : null}
    </section>
  );
}
