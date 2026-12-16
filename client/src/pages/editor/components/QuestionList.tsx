/**
 * QuestionList — left rail of the editor.
 *  - Number, type icon, prompt excerpt, image thumbnail, publish-issue badge, save state,
 *    and avatars of co-editors focused on each question.
 *  - Reorder by drag and drop (@dnd-kit/sortable; pointer or keyboard via the grip) and with
 *    explicit Move up / Move down buttons on the selected question.
 *  - Add question with a type picker; duplicate / delete on the selected question.
 */
import { memo, useMemo, useRef } from 'react';
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type UniqueIdentifier,
} from '@dnd-kit/core';
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { mediaUrl } from '../../../../../shared/constants.ts';
import type { QuestionType } from '../../../../../shared/types.ts';
import { QUESTION_TYPE_HINTS, QUESTION_TYPE_LABELS } from '../../../game-ui/index.ts';
import {
  Avatar,
  cx,
  IconAlert,
  IconButton,
  IconChevronDown,
  IconChevronUp,
  IconDuplicate,
  IconGrip,
  IconPlus,
  IconTrash,
  Menu,
  Spinner,
  type MenuItem,
} from '../../../ui/index.ts';
import { formatDurationShort, QUESTION_TYPES } from '../editorModel.ts';
import type { QuestionView } from '../syncEngine.ts';
import { QuestionTypeIcon } from './QuestionTypeIcon.tsx';

export interface PresencePerson {
  id: string;
  name: string;
}

export interface QuestionListProps {
  order: readonly string[];
  questions: Readonly<Record<string, QuestionView>>;
  selectedId: string | null;
  issueCounts: Readonly<Record<string, number>>;
  presenceByQuestion: ReadonlyMap<string, PresencePerson[]>;
  onSelect: (id: string) => void;
  onReorder: (ids: string[]) => void;
  onMove: (id: string, delta: -1 | 1) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
  onAdd: (type: QuestionType) => void;
  adding: boolean;
  duplicatingId: string | null;
  disabled?: boolean;
}

export function QuestionList(props: QuestionListProps) {
  const { order, questions, selectedId, onReorder, onAdd, adding, disabled } = props;
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const position = (id: UniqueIdentifier) => order.indexOf(String(id)) + 1;
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up question ${position(active.id)}.`,
    onDragOver: ({ active, over }) =>
      over ? `Question ${position(active.id)} is over position ${position(over.id)}.` : `Question ${position(active.id)} is not over a position.`,
    onDragEnd: ({ active, over }) =>
      over ? `Question ${position(active.id)} dropped at position ${position(over.id)}.` : `Question ${position(active.id)} dropped.`,
    onDragCancel: ({ active }) => `Move cancelled. Question ${position(active.id)} is back where it was.`,
  };

  function handleDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    const from = order.indexOf(String(active.id));
    const to = order.indexOf(String(over.id));
    if (from === -1 || to === -1) return;
    onReorder(arrayMove([...order], from, to));
  }

  const selectedIndex = selectedId ? order.indexOf(selectedId) : -1;
  const addItems: MenuItem[] = QUESTION_TYPES.map((type) => ({
    label: QUESTION_TYPE_LABELS[type],
    description: QUESTION_TYPE_HINTS[type],
    icon: <QuestionTypeIcon type={type} />,
    onSelect: () => onAdd(type),
  }));

  return (
    <nav aria-label="Questions" className="flex min-h-0 flex-col gap-3">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-lg font-bold">Questions</h2>
        <span className="text-sm text-ink-muted">{order.length} / 100</span>
      </div>

      {/* Above the list and outside its scroll area, so the type picker is never clipped by it
          and is reachable without scrolling a long list. */}
      <Menu
        label={selectedIndex >= 0 && selectedIndex < order.length - 1 ? `Add a question after question ${selectedIndex + 1}` : 'Add a question'}
        items={addItems}
        align="start"
        triggerVariant="secondary"
        className="w-full shrink-0"
        triggerClassName={cx('w-full', (adding || disabled) && 'pointer-events-none opacity-55')}
        trigger={
          <span id="add-question-trigger" className="inline-flex items-center gap-2">
            {adding ? <Spinner size={18} /> : <IconPlus size={18} />}
            {adding ? 'Adding…' : 'Add question'}
          </span>
        }
      />

      {order.length > 0 ? (
        // Scrolls on its own when the editor caps the rail's height (p-1 keeps focus rings visible).
        <div className="-m-1 min-h-0 p-1 lg:overflow-y-auto">
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleDragEnd}
            accessibility={{
              announcements,
              screenReaderInstructions: {
                draggable:
                  'To reorder, press Space or Enter to pick up the question, use the arrow keys to move it, then press Space or Enter to drop it. Press Escape to cancel. The Move up and Move down buttons do the same.',
              },
            }}
          >
            <SortableContext items={order as string[]} strategy={verticalListSortingStrategy}>
              <ol className="flex flex-col gap-2">
                {order.map((id, i) => {
                  const view = questions[id];
                  if (!view) return null;
                  return (
                    <SortableQuestion
                      key={id}
                      view={view}
                      index={i}
                      total={order.length}
                      selected={id === selectedId}
                      issueCount={props.issueCounts[id] ?? 0}
                      people={props.presenceByQuestion.get(id)}
                      duplicating={props.duplicatingId === id}
                      disabled={disabled}
                      onSelect={props.onSelect}
                      onMove={props.onMove}
                      onDuplicate={props.onDuplicate}
                      onDelete={props.onDelete}
                    />
                  );
                })}
              </ol>
            </SortableContext>
          </DndContext>
        </div>
      ) : null}
    </nav>
  );
}

interface SortableQuestionProps {
  view: QuestionView;
  index: number;
  total: number;
  selected: boolean;
  issueCount: number;
  people: PresencePerson[] | undefined;
  duplicating: boolean;
  disabled?: boolean;
  onSelect: (id: string) => void;
  onMove: (id: string, delta: -1 | 1) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
}

const SortableQuestion = memo(function SortableQuestion({
  view,
  index,
  total,
  selected,
  issueCount,
  people,
  duplicating,
  disabled,
  onSelect,
  onMove,
  onDuplicate,
  onDelete,
}: SortableQuestionProps) {
  const { id, local } = view;
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id, disabled });
  const n = index + 1;
  const thumb = mediaUrl(local.imageKey);
  const prompt = local.prompt.trim();
  const upRef = useRef<HTMLButtonElement>(null);
  const downRef = useRef<HTMLButtonElement>(null);

  // Keep keyboard focus on a usable button when a move reaches the top or bottom edge.
  function move(delta: -1 | 1) {
    onMove(id, delta);
    const atEdge = delta === -1 ? index === 1 : index === total - 2;
    if (atEdge) requestAnimationFrame(() => (delta === -1 ? downRef : upRef).current?.focus());
  }

  const status = useMemo(() => {
    if (view.conflict) return { tone: 'bad' as const, text: 'Conflict' };
    if (view.error) return { tone: 'bad' as const, text: 'Not saved' };
    if (view.retrying) return { tone: 'warn' as const, text: 'Offline' };
    if (view.remoteChangeBy) return { tone: 'warn' as const, text: `Changed by ${view.remoteChangeBy}` };
    if (view.updatedBy) return { tone: 'info' as const, text: `Updated by ${view.updatedBy}` };
    if (view.dirty || view.saving) return { tone: 'muted' as const, text: 'Saving…' };
    return null;
  }, [view]);

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cx('relative', isDragging && 'z-10')}
    >
      <div
        className={cx(
          'flex flex-col rounded-tile border-2 bg-surface transition-[border-color,box-shadow]',
          selected ? 'border-ink shadow-key' : 'border-line hover:border-line-strong',
          view.updatedBy && !selected && 'border-info',
          isDragging && 'shadow-pop',
        )}
      >
        <div className="flex items-stretch">
          <button
            type="button"
            ref={setActivatorNodeRef}
            {...attributes}
            {...listeners}
            aria-label={`Reorder question ${n}`}
            className="flex w-8 shrink-0 cursor-grab touch-none items-center justify-center rounded-l-[calc(var(--radius-tile)-2px)] text-ink-subtle hover:bg-paper hover:text-ink active:cursor-grabbing disabled:cursor-not-allowed"
          >
            <IconGrip size={18} />
          </button>
          <button
            type="button"
            onClick={() => onSelect(id)}
            aria-current={selected ? 'true' : undefined}
            className="flex min-w-0 flex-1 items-start gap-2.5 py-2.5 pr-2.5 text-left"
          >
            <span className="scoreboard w-6 shrink-0 pt-0.5 text-right text-xl leading-none text-ink">{n}</span>
            <span className="flex min-w-0 flex-1 flex-col gap-1">
              <span className={cx('line-clamp-2 break-words text-[0.9375rem] font-semibold leading-snug', prompt ? 'text-ink' : 'italic text-ink-subtle')}>
                {prompt || 'Untitled question'}
              </span>
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-muted">
                <span className="inline-flex items-center gap-1">
                  <QuestionTypeIcon type={local.type} size={14} />
                  {QUESTION_TYPE_LABELS[local.type]}
                </span>
                <span aria-hidden="true">·</span>
                <span>{formatDurationShort(local.durationSec)}</span>
                {issueCount > 0 ? (
                  <span className="inline-flex items-center gap-1 font-semibold text-warn">
                    <IconAlert size={13} />
                    {issueCount} to fix
                  </span>
                ) : null}
              </span>
              {status ? (
                <span
                  className={cx(
                    'truncate text-xs font-semibold',
                    status.tone === 'bad' && 'text-bad',
                    status.tone === 'warn' && 'text-warn',
                    status.tone === 'info' && 'text-info',
                    status.tone === 'muted' && 'text-ink-subtle',
                  )}
                >
                  {status.text}
                </span>
              ) : null}
            </span>
            {thumb ? <img src={thumb} alt="" className="h-11 w-11 shrink-0 rounded-lg border border-line object-cover" /> : null}
          </button>
        </div>

        {people && people.length > 0 ? (
          <div className="flex items-center gap-1.5 border-t border-line px-3 py-1.5" title={`${people.map((p) => p.name).join(', ')} here`}>
            <span className="flex -space-x-1.5" aria-hidden="true">
              {people.slice(0, 3).map((p) => (
                <Avatar key={p.id} name={p.name} id={p.id} size="xs" ring decorative />
              ))}
            </span>
            <span className="truncate text-xs font-medium text-ink-muted">
              {people.length === 1 ? `${people[0].name} is here` : `${people.length} people here`}
            </span>
          </div>
        ) : null}

        {selected ? (
          <div className="flex items-center gap-0.5 border-t border-line px-1.5 py-1">
            <IconButton
              ref={upRef}
              label={`Move question ${n} up`}
              icon={<IconChevronUp size={18} />}
              size="sm"
              disabled={disabled || index === 0}
              onClick={() => move(-1)}
            />
            <IconButton
              ref={downRef}
              label={`Move question ${n} down`}
              icon={<IconChevronDown size={18} />}
              size="sm"
              disabled={disabled || index === total - 1}
              onClick={() => move(1)}
            />
            <span className="flex-1" />
            <IconButton
              label={`Duplicate question ${n}`}
              icon={<IconDuplicate size={18} />}
              size="sm"
              loading={duplicating}
              disabled={disabled}
              onClick={() => onDuplicate(id)}
            />
            <IconButton
              label={`Delete question ${n}`}
              icon={<IconTrash size={18} />}
              size="sm"
              disabled={disabled}
              className="text-bad"
              onClick={() => onDelete(id)}
            />
          </div>
        ) : null}
      </div>
    </li>
  );
});
