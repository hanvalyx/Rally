/**
 * One character of the Christmas cast on the /cast page: live preview (the real animated character),
 * name (saved on blur / Enter), costume (Santa / Elf, saved on click), and Upload photo / Adjust /
 * Reset to cartoon. Name and costume are meta-only saves (JSON PUT); photos go through the editor dialog.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { CAST_NAME_MAX, COSTUMES, type CastCostume, type CastMemberEditable } from '../../../../shared/cast.ts';
import { CastCharacter } from '../../game-ui/cast/ChristmasCast.tsx';
import { errorMessage } from '../../lib/api.ts';
import { Badge, Button, Card, cx, IconAlert, IconCheck, IconEdit, IconRefresh, Spinner, Switch, TextField, formatRelativeTime } from '../../ui/index.ts';
import { characterLabel, FilePickButton, REDUCED_MOTION_NOTE } from './CastEditorDialog.tsx';
import { cleanCastName, validateCastMeta, type CastMeta } from './cropModel.ts';

export const COSTUME_LABEL: Record<CastCostume, string> = { santa: 'Santa', elf: 'Elf' };
const COSTUME_HINT: Record<CastCostume, string> = { santa: 'Red suit, white fur', elf: 'Green tunic, pointy hat' };

export interface CastCardProps {
  member: CastMemberEditable;
  /** Saves name / costume (meta only); rejects with a message-bearing error. */
  onSaveMeta: (meta: CastMeta) => Promise<void>;
  onPickFile: (file: File) => void;
  onAdjust: () => void;
  onReset: () => void;
  /** Start with the preview animated (false when the viewer prefers reduced motion). */
  animatedDefault?: boolean;
  /** The viewer prefers reduced motion: the preview stays still and a note replaces the Animate switch. */
  reducedMotion?: boolean;
}

type SaveState = { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved' } | { kind: 'error'; message: string };

export function CastCard({ member, onSaveMeta, onPickFile, onAdjust, onReset, animatedDefault = true, reducedMotion = false }: CastCardProps) {
  const ids = useId();
  const titleId = `${ids}-title`;
  const uploadHintId = `${ids}-upload-hint`;
  const adjustHintId = `${ids}-adjust-hint`;
  const label = characterLabel(member.slot);
  const [animated, setAnimated] = useState(animatedDefault);
  const [name, setName] = useState(member.name);
  const [nameState, setNameState] = useState<SaveState>({ kind: 'idle' });
  const [costumeState, setCostumeState] = useState<SaveState>({ kind: 'idle' });
  const [pendingCostume, setPendingCostume] = useState<CastCostume | null>(null);
  const editingName = useRef(false);
  const nameInFlight = useRef(false);
  const hasPhoto = member.headUrl !== null;
  const canAdjust = member.sourceUrl !== null;
  const isDefault = member.updatedAt === null;
  const costume = pendingCostume ?? member.costume;

  // Follow the saved name (e.g. after Reset) unless the host is typing.
  useEffect(() => {
    if (!editingName.current) setName(member.name);
  }, [member.name]);

  async function commitName() {
    editingName.current = false;
    if (nameInFlight.current) return;
    const clean = cleanCastName(name);
    if (clean === member.name) {
      setName(clean);
      return;
    }
    const check = validateCastMeta({ name: clean });
    if (!check.ok) {
      setNameState({ kind: 'error', message: check.errors.name ?? 'Enter a shorter name' });
      return;
    }
    setNameState({ kind: 'saving' });
    nameInFlight.current = true;
    try {
      await onSaveMeta(check.meta);
      if (!editingName.current) setName(clean);
      setNameState({ kind: 'saved' });
    } catch (err) {
      setNameState({ kind: 'error', message: errorMessage(err) });
    } finally {
      nameInFlight.current = false;
    }
  }

  async function chooseCostume(next: CastCostume) {
    if (next === costume) return;
    setPendingCostume(next);
    setCostumeState({ kind: 'saving' });
    try {
      await onSaveMeta({ costume: next });
      setCostumeState({ kind: 'saved' });
    } catch (err) {
      setCostumeState({ kind: 'error', message: errorMessage(err) });
    } finally {
      setPendingCostume(null);
    }
  }

  const previewMember = { slot: member.slot, name: member.name, costume, headUrl: member.headUrl };

  return (
    <Card as="article" aria-labelledby={titleId} className="flex h-full flex-col gap-5" data-cast-card={member.slot}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={titleId} className="text-[1.375rem] font-bold leading-snug">
          {label}
          {member.name ? <span className="font-semibold text-ink-muted"> · {member.name}</span> : null}
        </h2>
        {hasPhoto ? (
          <Badge tone="success" dot>
            Photo face
          </Badge>
        ) : (
          <Badge tone="neutral">Cartoon face</Badge>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <div className="stage stage-bg relative grid h-64 place-items-center overflow-hidden rounded-card" data-cast-card-preview="">
          <CastCharacter member={previewMember} pose="wave" size={200} animated={animated && !reducedMotion} />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          {reducedMotion ? (
            <span className="text-sm text-ink-muted">{REDUCED_MOTION_NOTE}</span>
          ) : (
            <Switch checked={animated} onChange={setAnimated} label="Animate preview" labelPosition="end" />
          )}
          {member.updatedAt ? (
            <span className="text-sm text-ink-muted">
              Saved <time dateTime={new Date(member.updatedAt).toISOString()}>{formatRelativeTime(member.updatedAt)}</time>
            </span>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap gap-3">
        <FilePickButton
          label={hasPhoto ? 'Upload new photo' : 'Upload photo'}
          variant={hasPhoto ? 'secondary' : 'primary'}
          describedBy={uploadHintId}
          onPick={(file) => file && onPickFile(file)}
        />
        <Button variant="secondary" icon={<IconEdit size={18} />} onClick={onAdjust} disabled={!canAdjust} aria-describedby={!canAdjust ? adjustHintId : undefined}>
          Adjust
        </Button>
        <Button variant="ghost" icon={<IconRefresh size={18} />} onClick={onReset} disabled={isDefault} className={isDefault ? undefined : 'text-bad!'}>
          Reset to cartoon
        </Button>
      </div>
      <p id={uploadHintId} className="-mt-2 text-sm text-ink-muted">
        A front-facing photo works best. It is prepared right here; nothing is shared until you save.
      </p>
      {!canAdjust ? (
        <p id={adjustHintId} className="sr-only">
          Upload a photo first to adjust it.
        </p>
      ) : null}

      <div className="grid gap-5 border-t border-line pt-5">
        <TextField
          label="Name tag"
          optional
          value={name}
          maxLength={CAST_NAME_MAX}
          showCount
          placeholder={member.slot === 1 ? 'e.g. Santa Sam' : 'e.g. Elf Ellie'}
          hint="Painted on a little name plate on the lobby sleigh, under this character."
          error={nameState.kind === 'error' ? nameState.message : null}
          onFocus={() => (editingName.current = true)}
          onChange={(e) => {
            editingName.current = true;
            setName(e.target.value);
            if (nameState.kind !== 'idle') setNameState({ kind: 'idle' });
          }}
          onBlur={() => void commitName()}
          onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void commitName();
            }
          }}
          trailing={<SaveMark state={nameState} />}
        />

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-sm font-semibold text-ink">Costume</legend>
          <div className="grid grid-cols-2 gap-3">
            {COSTUMES.map((c) => (
              <label
                key={c}
                className={cx(
                  'group relative flex min-h-16 cursor-pointer items-center gap-3 rounded-control border-2 px-3.5 py-2.5 transition-colors',
                  'has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-cobalt',
                  costume === c ? 'border-ink bg-flare-soft' : 'border-line-strong bg-surface hover:bg-paper',
                )}
              >
                <input
                  type="radio"
                  name={`${ids}-costume`}
                  value={c}
                  checked={costume === c}
                  onChange={() => void chooseCostume(c)}
                  className="sr-only"
                />
                <CostumeSwatch costume={c} />
                <span className="flex flex-col">
                  <span className="font-semibold text-ink">{COSTUME_LABEL[c]}</span>
                  <span className="text-xs text-ink-muted">{COSTUME_HINT[c]}</span>
                </span>
                {costume === c ? <IconCheck size={18} strokeWidth={3} className="ml-auto shrink-0 text-ink" /> : null}
              </label>
            ))}
          </div>
          <p aria-live="polite" className={cx('min-h-5 text-sm', costumeState.kind === 'error' ? 'font-medium text-bad' : 'text-ink-muted')}>
            {costumeState.kind === 'saving' ? 'Saving…' : costumeState.kind === 'saved' ? 'Costume saved.' : costumeState.kind === 'error' ? costumeState.message : ''}
          </p>
        </fieldset>
      </div>
    </Card>
  );
}

function SaveMark({ state }: { state: SaveState }) {
  if (state.kind === 'saving') {
    return (
      <span className="inline-flex h-10 w-10 items-center justify-center text-ink-muted" role="status" aria-label="Saving name">
        <Spinner size={18} />
      </span>
    );
  }
  if (state.kind === 'saved') {
    return (
      <span className="inline-flex h-10 w-10 items-center justify-center text-good" role="status" aria-label="Name saved">
        <IconCheck size={18} strokeWidth={3} />
      </span>
    );
  }
  if (state.kind === 'error') {
    return (
      <span className="inline-flex h-10 w-10 items-center justify-center text-bad" aria-hidden="true">
        <IconAlert size={18} />
      </span>
    );
  }
  return null;
}

/** Tiny costume colour chip (decorative). */
function CostumeSwatch({ costume }: { costume: CastCostume }) {
  const santa = costume === 'santa';
  return (
    <svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true" focusable="false" className="shrink-0">
      <path d={santa ? 'M6 21C7 12 12 6 18 6c4 0 7 3 7.5 8' : 'M7 22L17 4l9 18'} fill={santa ? '#c62b3a' : '#2f9e55'} />
      <rect x="4" y="20" width="24" height="7" rx="3.5" fill={santa ? '#fffef7' : '#ffd23f'} />
      <circle cx={santa ? 25.5 : 17} cy={santa ? 15 : 4.5} r="3" fill={santa ? '#fffef7' : '#ffd23f'} />
    </svg>
  );
}
