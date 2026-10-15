import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import { ChevronDownGlyph, FileGlyph, ReviewGlyph } from '../../../../components/icons/index.js';
import type { ChangeEntry } from '../../../../entities/workspace/model/files.js';
import type { WorkspaceChangeSummary } from '../model/completion-summary.js';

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
  defaultExpanded = false,
}: {
  summary: WorkspaceChangeSummary;
  onViewChanges?: () => void;
  onReviewChanges?: () => void;
  defaultExpanded?: boolean;
}): React.JSX.Element {
  const [isExpanded, setIsExpanded] = useState(defaultExpanded);
  const remainingFiles = Math.max(0, summary.filesChanged - summary.preview.length);

  return (
    <section className="w-full min-w-0 max-w-full rounded-card border border-border bg-card px-3 py-2.5" aria-label="Changes in this worktree">
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          aria-expanded={isExpanded}
          aria-controls="workspace-changed-files"
          onClick={() => setIsExpanded((open) => !open)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span aria-hidden="true" className={`flex size-3.5 shrink-0 items-center justify-center text-muted-foreground transition-transform duration-(--duration-fast) ${isExpanded ? 'rotate-0' : '-rotate-90'}`}>
            <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
          </span>
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate type-caption font-medium text-foreground">Changes in this worktree</span>
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 type-hint normal-case tracking-normal">
              <span className="whitespace-nowrap text-muted-foreground">{countLabel(summary.filesChanged, 'file')} changed</span>
              {(summary.additions > 0 || summary.removals > 0) && (
                <span className="flex items-center gap-1.5 whitespace-nowrap tabular-nums">
                  {summary.additions > 0 && <span className="text-success">+{summary.additions}</span>}
                  {summary.removals > 0 && <span className="text-danger">−{summary.removals}</span>}
                </span>
              )}
            </span>
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            label="View Changes"
            tooltip="View Changes"
            size="sm"
            variant="secondary"
            className="rounded-sm"
            isIconOnly
            icon={<Icon icon={FileGlyph} size="xsm" color="inherit" />}
            onClick={onViewChanges}
          />
          {onReviewChanges && (
            <Button
              label="Review"
              tooltip="Review"
              size="sm"
              variant="secondary"
              className="rounded-sm"
              isIconOnly
              icon={<Icon icon={ReviewGlyph} size="xsm" color="inherit" />}
              onClick={onReviewChanges}
            />
          )}
        </div>
      </div>
      <div
        id="workspace-changed-files"
        className="grid grid-cols-[minmax(0,1fr)] transition-[grid-template-rows,opacity] duration-(--duration-medium) ease-(--ease-emphasized)"
        style={{ gridTemplateRows: isExpanded ? '1fr' : '0fr', opacity: isExpanded ? 1 : 0 }}
        aria-hidden={!isExpanded}
        inert={!isExpanded ? true : undefined}
      >
        <div className="min-w-0 min-h-0 overflow-hidden">
          <div className="mt-2.5 border-t border-border pt-2">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <p className="type-hint normal-case tracking-normal text-muted-foreground">{fileBreakdown(summary)}</p>
              <p className="type-hint normal-case tracking-normal text-muted-foreground">{countLabel(summary.changedLines, 'line')} changed</p>
            </div>
            <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 type-hint normal-case tracking-normal">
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
              {remainingFiles > 0 && <li className="py-0.5 type-hint normal-case tracking-normal text-muted-foreground">+ {remainingFiles} more {remainingFiles === 1 ? 'file' : 'files'}</li>}
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}
