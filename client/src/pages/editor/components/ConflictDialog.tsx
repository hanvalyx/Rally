/**
 * ConflictDialog — a save hit 409 because someone else changed the same question.
 * Shows what differs (theirs vs yours) and lets the user Keep mine (re-save on top of
 * their revision) or Use theirs (discard local edits). Nothing is decided silently.
 */
import type { Question } from '../../../../../shared/types.ts';
import { QUESTION_TYPE_LABELS, optionStyle } from '../../../game-ui/index.ts';
import { Button, Dialog, IconCheck } from '../../../ui/index.ts';
import { contentOf, describeImageDisplay, formatDuration, pointsLabel, type QuestionContent } from '../editorModel.ts';

export interface ConflictDialogProps {
  open: boolean;
  questionNumber: number;
  theirs: Question | null;
  mine: QuestionContent | null;
  onKeepMine: () => void;
  onUseTheirs: () => void;
  /** Close without deciding (the conflict stays flagged in the save indicator). */
  onLater: () => void;
}

interface Row {
  label: string;
  theirs: string;
  mine: string;
}

function optionsSummary(c: QuestionContent): string {
  if (c.options.length === 0) return '(no answers)';
  return c.options
    .map((o, i) => `${optionStyle(i).letter}. ${o.text.trim() || (o.imageKey ? '[image]' : '(empty)')}${o.isCorrect ? ' ✓' : ''}`)
    .join('\n');
}

function diffRows(theirs: QuestionContent, mine: QuestionContent): Row[] {
  const rows: Row[] = [];
  const add = (label: string, a: string, b: string) => {
    if (a.trim() !== b.trim()) rows.push({ label, theirs: a, mine: b });
  };
  add('Type', QUESTION_TYPE_LABELS[theirs.type], QUESTION_TYPE_LABELS[mine.type]);
  add('Question', theirs.prompt || '(empty)', mine.prompt || '(empty)');
  add('Image', theirs.imageKey ? 'Has an image' : 'No image', mine.imageKey ? 'Has an image' : 'No image');
  add('Image description', theirs.imageAlt || '(none)', mine.imageAlt || '(none)');
  if (theirs.imageKey || mine.imageKey) {
    add('Image framing', describeImageDisplay(theirs.imageKey ? theirs.imageDisplay : null), describeImageDisplay(mine.imageKey ? mine.imageDisplay : null));
  }
  add('Time limit', formatDuration(theirs.durationSec), formatDuration(mine.durationSec));
  add('Points', pointsLabel(theirs.points), pointsLabel(mine.points));
  add('Answers', optionsSummary(theirs), optionsSummary(mine));
  add('Explanation', theirs.explanation || '(none)', mine.explanation || '(none)');
  return rows;
}

export function ConflictDialog({ open, questionNumber, theirs, mine, onKeepMine, onUseTheirs, onLater }: ConflictDialogProps) {
  if (!theirs || !mine) return null;
  const who = theirs.updatedBy?.displayName ?? 'A co-editor';
  const rows = diffRows(contentOf(theirs), mine);

  return (
    <Dialog
      open={open}
      onClose={onLater}
      size="lg"
      role="alertdialog"
      title={`Question ${questionNumber} was changed by ${who}`}
      description="You both edited this question at the same time. Choose which version to keep — the other one will be replaced."
      footer={
        <>
          <Button variant="ghost" onClick={onLater}>
            Decide later
          </Button>
          <Button onClick={onUseTheirs}>Use theirs</Button>
          <Button variant="primary" icon={<IconCheck size={18} />} onClick={onKeepMine}>
            Keep mine
          </Button>
        </>
      }
    >
      {rows.length === 0 ? (
        <p className="text-[0.9375rem] text-ink-muted">The differences are only in spacing.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <caption className="sr-only">Differences between their version and yours</caption>
            <thead>
              <tr className="border-b border-line text-ink-muted">
                <th scope="col" className="py-2 pr-3 font-semibold">
                  Field
                </th>
                <th scope="col" className="py-2 pr-3 font-semibold">
                  {who}’s version
                </th>
                <th scope="col" className="py-2 font-semibold">
                  Your version
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.label} className="border-b border-line align-top last:border-0">
                  <th scope="row" className="py-2.5 pr-3 font-semibold text-ink">
                    {r.label}
                  </th>
                  <td className="whitespace-pre-line break-words py-2.5 pr-3 text-ink">{r.theirs}</td>
                  <td className="whitespace-pre-line break-words py-2.5 text-ink">{r.mine}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Dialog>
  );
}
