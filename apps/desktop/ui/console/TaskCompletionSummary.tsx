import { Button } from '@astryxdesign/core/Button';
import type { ChangeEntry } from './workspace-model.js';
import type { WorkspaceChangeSummary } from './task-completion-summary.js';

function countLabel(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function fileBreakdown(summary: WorkspaceChangeSummary): string {
  const parts: string[] = [];
  if (summary.updatedFiles > 0) parts.push(`${countLabel(summary.updatedFiles, 'file')} updated`);
  if (summary.addedFiles > 0) parts.push(`${countLabel(summary.addedFiles, 'file')} added`);
  if (summary.removedFiles > 0) parts.push(`${countLabel(summary.removedFiles, 'file')} removed`);
  return parts.join(' · ');
}

function fileName(change: ChangeEntry): string {
  return change.path.split('/').at(-1) ?? change.path;
}

function directoryName(change: ChangeEntry): string | null {
  const separator = change.path.lastIndexOf('/');
  return separator > -1 ? change.path.slice(0, separator) : null;
}

export function TaskCompletionSummary({
  summary,
  onViewChanges,
  onReviewChanges,
}: {
  summary: WorkspaceChangeSummary;
  onViewChanges?: () => void;
  /** Opens the AI review of these saved changes directly. */
  onReviewChanges?: () => void;
}): React.JSX.Element {
  const remainingFiles = Math.max(0, summary.filesChanged - summary.preview.length);

  return (
    <section className="w-full min-w-0 max-w-full rounded-card border border-border bg-card px-3 py-2.5" aria-label="Changes in this worktree">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="type-caption font-medium text-foreground">Changes in this worktree</p>
        <p className="type-hint normal-case tracking-normal text-muted-foreground">
          {countLabel(summary.filesChanged, 'file')} changed · {countLabel(summary.changedLines, 'line')} changed
        </p>
      </div>
      <p className="mt-0.5 type-hint normal-case tracking-normal text-muted-foreground">
        {fileBreakdown(summary)}
      </p>

      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 type-hint normal-case tracking-normal">
        <span className="text-success">+{summary.additions} {summary.additions === 1 ? 'addition' : 'additions'}</span>
        <span className="text-danger">−{summary.removals} {summary.removals === 1 ? 'removal' : 'removals'}</span>
      </div>

      <ul className="mt-2 border-t border-border pt-1.5" aria-label="Changed file preview">
        {summary.preview.map((change) => {
          const directory = directoryName(change);
          return (
            <li key={change.path} className="flex min-w-0 items-baseline justify-between gap-3 py-0.5 type-hint normal-case tracking-normal">
              <span className="min-w-0 truncate text-foreground">
                {fileName(change)}
                {directory && <span className="text-muted-foreground"> · {directory}</span>}
              </span>
              <span className="shrink-0 text-muted-foreground">
                {change.additions > 0 && <span className="text-success">+{change.additions}</span>}
                {change.additions > 0 && change.deletions > 0 && ' '}
                {change.deletions > 0 && <span className="text-danger">−{change.deletions}</span>}
              </span>
            </li>
          );
        })}
        {remainingFiles > 0 && (
          <li className="py-0.5 type-hint normal-case tracking-normal text-muted-foreground">
            + {remainingFiles} more {remainingFiles === 1 ? 'file' : 'files'}
          </li>
        )}
      </ul>

      {/* Two destinations for the same change set: the files themselves, and
          what the reviewers would say about them. */}
      <div className="mt-2 flex items-center gap-1.5 border-t border-border pt-2">
        <Button label="View Changes" size="sm" onClick={onViewChanges} />
        {onReviewChanges && (
          <Button label="Review" size="sm" variant="secondary" onClick={onReviewChanges} />
        )}
      </div>
    </section>
  );
}
