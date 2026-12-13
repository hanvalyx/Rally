/**
 * PublishIssuesDialog — lists the problems a 422 publish returned, grouped by question,
 * with a "Go to" action that selects the question and focuses the offending field.
 */
import type { ValidationIssue } from '../../../../../shared/types.ts';
import { Button, Dialog, IconAlert, IconChevronRight } from '../../../ui/index.ts';

export interface PublishIssuesDialogProps {
  open: boolean;
  message: string;
  issues: readonly ValidationIssue[];
  /** questionId → 1-based number in the current list. */
  numberOf: (questionId: string) => number | null;
  onJump: (issue: ValidationIssue) => void;
  onClose: () => void;
}

export function PublishIssuesDialog({ open, message, issues, numberOf, onJump, onClose }: PublishIssuesDialogProps) {
  const quizLevel = issues.filter((i) => i.questionId === null);
  const byQuestion = new Map<string, ValidationIssue[]>();
  for (const issue of issues) {
    if (issue.questionId === null) continue;
    const list = byQuestion.get(issue.questionId) ?? [];
    list.push(issue);
    byQuestion.set(issue.questionId, list);
  }
  const groups = [...byQuestion.entries()].sort((a, b) => (numberOf(a[0]) ?? 999) - (numberOf(b[0]) ?? 999));

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="A few things to fix before publishing"
      description={message || 'Players can only see a quiz once every question is complete.'}
      footer={
        <Button variant="primary" onClick={onClose}>
          OK
        </Button>
      }
    >
      <ul className="flex flex-col gap-3">
        {quizLevel.map((issue) => (
          <li key={`${issue.field}-${issue.message}`} className="flex items-center gap-3 rounded-control border border-line p-3">
            <IconAlert size={18} className="shrink-0 text-warn" />
            <span className="min-w-0 flex-1 text-[0.9375rem] font-medium">{issue.message}</span>
            <Button size="sm" variant="ghost" iconRight={<IconChevronRight size={16} />} onClick={() => onJump(issue)}>
              Fix
            </Button>
          </li>
        ))}
        {groups.map(([questionId, list]) => {
          const n = numberOf(questionId);
          return (
            <li key={questionId} className="flex flex-col gap-2 rounded-control border border-line p-3">
              <div className="flex items-center justify-between gap-3">
                <span className="font-semibold">{n ? `Question ${n}` : 'A question'}</span>
                <Button size="sm" variant="secondary" iconRight={<IconChevronRight size={16} />} onClick={() => onJump(list[0])}>
                  Go to question
                </Button>
              </div>
              <ul className="flex flex-col gap-1 text-sm text-ink-muted">
                {list.map((issue) => (
                  <li key={`${issue.field}-${issue.message}`} className="flex items-start gap-2">
                    <IconAlert size={15} className="mt-0.5 shrink-0 text-warn" />
                    {issue.message}
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
    </Dialog>
  );
}
