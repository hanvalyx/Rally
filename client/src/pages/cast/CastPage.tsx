/**
 * /cast (signed in) — the host's Christmas cast: two chibi characters wearing faces from the host's
 * photos, shown in Christmas-theme games on the players' join screen (once the PIN is known) and in
 * the lobby on the big screen. Works in both themes (festive snow + lights in Christmas).
 *
 *   GET    /api/cast          both characters (CastMemberEditable)
 *   PUT    /api/cast/:slot    name / costume (JSON) · photo + head + crop (multipart, CastEditorDialog)
 *   DELETE /api/cast/:slot    Reset to cartoon (confirmed; deletes the photo)
 *
 * Every save makes the server push the new cast to this host's open lobbies, so they update at once.
 * Photos are processed in this browser (background removal, crop, head render) and only uploaded on
 * Save; players only ever get the cut-out head image.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { DEFAULT_CAST, type CastMemberEditable, type CastMemberView, type CastSlot } from '../../../../shared/cast.ts';
import { ChristmasCast } from '../../game-ui/cast/ChristmasCast.tsx';
import { Snowfall, StringLights } from '../../game-ui/Festive.tsx';
import { errorMessage } from '../../lib/api.ts';
import { useTheme } from '../../lib/theme.tsx';
import {
  AppShell,
  Button,
  Card,
  ConfirmDialog,
  ErrorState,
  IconArrowLeft,
  IconPause,
  IconPlay,
  IconSparkle,
  IconUsers,
  PageHeader,
  Skeleton,
  SkeletonText,
  useReducedMotion,
  useToast,
} from '../../ui/index.ts';
import { CastCard } from './CastCard.tsx';
import { fetchCast, resetCastMember, saveCastMeta } from './castApi.ts';
import { CAST_PRIVACY_LINE, CastEditorDialog, characterLabel, REDUCED_MOTION_NOTE, type EditorRequest } from './CastEditorDialog.tsx';
import type { CastMeta } from './cropModel.ts';

export type CastLoad = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; data: CastMemberEditable[] };

const toView = (m: CastMemberEditable): CastMemberView => ({ slot: m.slot, name: m.name, costume: m.costume, headUrl: m.headUrl });

export default function CastPage() {
  const toast = useToast();
  const { theme } = useTheme();
  const reducedMotion = useReducedMotion();
  const [cast, setCast] = useState<CastLoad>({ status: 'loading' });
  const [editor, setEditor] = useState<{ slot: CastSlot; session: number; request: EditorRequest } | null>(null);
  const [resetSlot, setResetSlot] = useState<CastSlot | null>(null);
  const [heroPaused, setHeroPaused] = useState(false);
  const seq = useRef(0);

  const load = useCallback(async () => {
    setCast({ status: 'loading' });
    try {
      setCast({ status: 'ready', data: await fetchCast() });
    } catch (err) {
      setCast({ status: 'error', message: errorMessage(err) });
    }
  }, []);

  useEffect(() => {
    document.title = 'Christmas cast — Rally';
    void load();
  }, [load]);

  const replace = (m: CastMemberEditable) =>
    setCast((s) => (s.status === 'ready' ? { status: 'ready', data: s.data.map((x) => (x.slot === m.slot ? m : x)) } : s));
  const memberOf = (slot: CastSlot | undefined) => (cast.status === 'ready' && slot ? (cast.data.find((m) => m.slot === slot) ?? null) : null);

  /** From a card: a new editing session (fresh dialog). */
  function openEditor(slot: CastSlot, request: { kind: 'upload'; file: File } | { kind: 'adjust' }) {
    seq.current += 1;
    const nonce = seq.current;
    setEditor({ slot, session: nonce, request: request.kind === 'upload' ? { kind: 'upload', file: request.file, nonce } : { kind: 'adjust', nonce } });
  }

  /** Inside the dialog: another photo, same dialog. */
  function pickInDialog(file: File) {
    seq.current += 1;
    const nonce = seq.current;
    setEditor((e) => (e ? { ...e, request: { kind: 'upload', file, nonce } } : e));
  }

  async function saveMeta(slot: CastSlot, meta: CastMeta) {
    replace(await saveCastMeta(slot, meta));
  }

  const editing = memberOf(editor?.slot);
  const other = editor && cast.status === 'ready' ? cast.data.find((m) => m.slot !== editor.slot) : undefined;
  const resetting = memberOf(resetSlot ?? undefined);

  return (
    <AppShell>
      <CastPageView
        cast={cast}
        christmas={theme === 'christmas'}
        animatedDefault={!reducedMotion}
        reducedMotion={reducedMotion}
        heroPaused={heroPaused}
        onHeroPausedChange={setHeroPaused}
        onRetry={load}
        onSaveMeta={saveMeta}
        onPickFile={(slot, file) => openEditor(slot, { kind: 'upload', file })}
        onAdjust={(slot) => openEditor(slot, { kind: 'adjust' })}
        onReset={setResetSlot}
      />

      <CastEditorDialog
        key={editor?.session ?? 0}
        request={editor && editing ? editor.request : null}
        member={editing}
        other={other ? toView(other) : null}
        onPickFile={pickInDialog}
        onSaved={(m) => {
          replace(m);
          setEditor(null);
          toast.success(`${m.name || characterLabel(m.slot)} is ready. Open lobbies show the new look right away.`, { title: 'Character saved' });
        }}
        onClose={() => setEditor(null)}
      />

      <ConfirmDialog
        open={resetting !== null}
        title={resetting ? `Reset ${resetting.name || characterLabel(resetting.slot)} to the cartoon?` : 'Reset to the cartoon?'}
        message="The photo is deleted and the character goes back to the cartoon face, with the default name and costume."
        confirmLabel="Reset to cartoon"
        tone="danger"
        onConfirm={async () => {
          if (!resetting) return;
          const m = await resetCastMember(resetting.slot);
          replace(m);
          toast.success(`${characterLabel(m.slot)} is back to the cartoon face.`);
        }}
        onClose={() => setResetSlot(null)}
      />
    </AppShell>
  );
}

// ---------------------------------------------------------------------------
// Stateless view (server-rendered in tests)
// ---------------------------------------------------------------------------

export interface CastPageViewProps {
  cast: CastLoad;
  christmas: boolean;
  animatedDefault?: boolean;
  /** The viewer prefers reduced motion: the artwork stays still, so no play / pause control. */
  reducedMotion?: boolean;
  heroPaused: boolean;
  onHeroPausedChange: (paused: boolean) => void;
  onRetry: () => void;
  onSaveMeta: (slot: CastSlot, meta: CastMeta) => Promise<void>;
  onPickFile: (slot: CastSlot, file: File) => void;
  onAdjust: (slot: CastSlot) => void;
  onReset: (slot: CastSlot) => void;
}

export function CastPageView({
  cast,
  christmas,
  animatedDefault = true,
  reducedMotion = false,
  heroPaused,
  onHeroPausedChange,
  onRetry,
  onSaveMeta,
  onPickFile,
  onAdjust,
  onReset,
}: CastPageViewProps) {
  const views: CastMemberView[] = cast.status === 'ready' ? cast.data.map(toView) : DEFAULT_CAST.map((m) => ({ ...m }));
  return (
    <>
      <PageHeader
        title="Christmas cast"
        description="Two festive characters wearing your faces. They greet players on the join screen and ride the sleigh in your lobby whenever a game uses the Christmas theme."
        back={
          <Link to="/dashboard" className="inline-flex items-center gap-1.5 self-start rounded-sm text-sm font-semibold text-ink-muted hover:text-ink hover:underline">
            <IconArrowLeft size={16} />
            My quizzes
          </Link>
        }
      />

      <section
        aria-labelledby="cast-hero-heading"
        className="stage stage-bg relative mb-8 overflow-hidden rounded-sheet px-4 pb-5 pt-9 text-white shadow-pop sm:px-6"
        data-cast-hero=""
      >
        {christmas ? (
          <>
            <Snowfall count={18} staticCount={6} />
            <StringLights count={12} />
          </>
        ) : null}
        <div className="relative mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 id="cast-hero-heading" className="text-xl font-bold">
            Your cast in action
          </h2>
          {reducedMotion ? (
            <p className="text-sm text-stage-200">{REDUCED_MOTION_NOTE}</p>
          ) : (
            <Button size="sm" variant="ghost" icon={heroPaused ? <IconPlay size={18} /> : <IconPause size={18} />} onClick={() => onHeroPausedChange(!heroPaused)} aria-pressed={heroPaused}>
              {heroPaused ? 'Play animation' : 'Pause animation'}
            </Button>
          )}
        </div>
        <div className="relative grid gap-4 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
          <figure className="flex min-w-0 flex-col gap-2 rounded-card bg-stage-950/35 p-3 ring-1 ring-white/10">
            <div className="grid h-[clamp(9rem,26vw,15rem)] place-items-center overflow-hidden">
              <ChristmasCast cast={views} scene="sleigh" paused={heroPaused} title="Lobby preview: both characters riding a sleigh full of presents" className="h-full w-auto max-w-full" />
            </div>
            <figcaption className="text-sm font-semibold text-stage-200">Lobby · on the big screen</figcaption>
          </figure>
          <figure className="flex min-w-0 flex-col gap-2 rounded-card bg-stage-950/35 p-3 ring-1 ring-white/10">
            <div className="grid h-[clamp(9rem,26vw,15rem)] place-items-center overflow-hidden">
              <ChristmasCast cast={views} scene="duo" paused={heroPaused} title="Join screen preview: both characters walking with gifts" className="h-full w-auto max-w-full" />
            </div>
            <figcaption className="text-sm font-semibold text-stage-200">Join screen · on players’ phones</figcaption>
          </figure>
        </div>
        {!christmas ? (
          <p className="relative mt-4 text-sm text-stage-200">Your cast appears in games that use the Christmas theme. Other games keep the classic look.</p>
        ) : null}
      </section>

      <div className="mb-8 grid gap-4 md:grid-cols-2">
        <div role="note" className="rounded-card border-2 border-cobalt/30 bg-cobalt-soft px-4 py-3" data-cast-privacy="">
          <p className="flex items-center gap-2 font-bold text-ink">
            <IconUsers size={18} className="shrink-0" />
            {CAST_PRIVACY_LINE}
          </p>
          <p className="mt-1 text-sm text-ink">
            Players see the cut-out character heads on their phones once they enter your game PIN, and everyone sees them on the lobby screen.
            Only use photos of people who are happy to appear. Reset a character any time to delete its photo from Rally.
          </p>
        </div>
        <div className="rounded-card border border-line bg-surface px-4 py-3">
          <p className="flex items-center gap-2 font-bold text-ink">
            <IconSparkle size={18} className="shrink-0" />
            Tips for a great character
          </p>
          <ul className="mt-1 list-disc pl-5 text-sm text-ink-muted">
            <li>A front-facing photo, head and shoulders, looking at the camera.</li>
            <li>A plain background works best: it is cut away automatically.</li>
            <li>Keep all the hair and the chin in the photo, in good light.</li>
          </ul>
        </div>
      </div>

      <section aria-label="Characters">
        {cast.status === 'loading' ? (
          <div aria-busy="true">
            <p role="status" className="sr-only">
              Loading your cast…
            </p>
            <ul className="grid gap-5 md:grid-cols-2">
              {[1, 2].map((i) => (
                <li key={i}>
                  <Card className="flex flex-col gap-4">
                    <Skeleton className="h-7 w-40" />
                    <Skeleton className="h-64 w-full rounded-card" />
                    <div className="flex gap-3">
                      <Skeleton className="h-12 w-36 rounded-control" />
                      <Skeleton className="h-12 w-24 rounded-control" />
                    </div>
                    <SkeletonText lines={2} />
                  </Card>
                </li>
              ))}
            </ul>
          </div>
        ) : cast.status === 'error' ? (
          <ErrorState title="Couldn’t load your cast" message={cast.message} onRetry={onRetry} />
        ) : (
          <ul className="grid gap-5 md:grid-cols-2">
            {cast.data.map((m) => (
              <li key={m.slot}>
                <CastCard
                  member={m}
                  animatedDefault={animatedDefault}
                  reducedMotion={reducedMotion}
                  onSaveMeta={(meta) => onSaveMeta(m.slot, meta)}
                  onPickFile={(file) => onPickFile(m.slot, file)}
                  onAdjust={() => onAdjust(m.slot)}
                  onReset={() => onReset(m.slot)}
                />
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
