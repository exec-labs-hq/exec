import { Fragment } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import { ChevronRightGlyph } from '../../../../components/icons/index.js';
import { showErrorToast } from '../../../../components/toast.js';
import type { DiffBreadcrumb } from '../model/diff-contracts.js';

interface DiffToolbarProps {
  breadcrumb: DiffBreadcrumb;
  content: string;
  mode: 'diff' | 'edit';
  onModeChange: (mode: 'diff' | 'edit') => void;
  split: boolean;
  onSplitChange: (split: boolean) => void;
}

/** Compact diff actions and the normalized repository-relative breadcrumb. */
export function DiffToolbar({ breadcrumb, content, mode, onModeChange, split, onSplitChange }: DiffToolbarProps): React.JSX.Element {
  return (
    <div className="flex min-h-10 shrink-0 items-center gap-2 border-b border-border px-3 text-[11.5px] text-muted-foreground">
      <nav aria-label="File path" className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-[12px]">
        {breadcrumb.directories.map((directory, index) => (
          <Fragment key={`${directory}:${index}`}>
            <span className="shrink-0 text-muted-foreground">{directory}</span>
            <span aria-hidden="true" className="shrink-0 text-icon-secondary"><Icon icon={ChevronRightGlyph} size="xsm" color="inherit" /></span>
          </Fragment>
        ))}
        {breadcrumb.fileType && <span aria-hidden="true" className="shrink-0 rounded-sm bg-primary px-1 py-0.5 text-[9px] font-semibold leading-none text-primary-foreground">{breadcrumb.fileType}</span>}
        <span className="min-w-0 truncate font-medium text-foreground">{breadcrumb.fileName}</span>
      </nav>
      <button type="button" className="rounded-sm px-2 py-1 interactive-surface" onClick={() => onSplitChange(false)} aria-pressed={!split}>Inline</button>
      <button type="button" className="rounded-sm px-2 py-1 interactive-surface" onClick={() => onSplitChange(true)} aria-pressed={split}>Split</button>
      <button
        type="button"
        className="rounded-sm px-2 py-1 interactive-surface"
        onClick={() => {
          if (!navigator.clipboard?.writeText) {
            showErrorToast("Couldn't copy to clipboard. Try again.", 'diff:copy');
            return;
          }
          void navigator.clipboard.writeText(content).catch(() => {
            showErrorToast("Couldn't copy to clipboard. Try again.", 'diff:copy');
          });
        }}
      >
        Copy
      </button>
      <div className="flex overflow-hidden rounded-card border border-border">
        <button type="button" className={'px-2 py-1 ' + (mode === 'diff' ? 'bg-accent text-foreground' : 'interactive-surface')} onClick={() => onModeChange('diff')}>Diff</button>
        <button type="button" className={'px-2 py-1 ' + (mode === 'edit' ? 'bg-accent text-foreground' : 'interactive-surface')} onClick={() => onModeChange('edit')}>Edit</button>
      </div>
    </div>
  );
}
