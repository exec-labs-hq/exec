import { useState, type ReactNode } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { CheckCheck, Minus } from 'lucide-react';
import {
  ChevronDownGlyph,
  ChevronRightGlyph,
  NewGlyph,
} from '../../../../components/icons/index.js';
import type { ChangeEntry } from '../../../../entities/workspace/model/files.js';
import type {
  GitWorkspaceAction,
  GitWorkspaceFile,
} from '../../../../platform/tauri/git/source-control-types.js';
import { ChangedFileRow } from './ChangedFileRow.js';
import { cardClass, CompactIconAction } from './SourceControlControls.js';

type Run = (action: GitWorkspaceAction) => Promise<boolean>;

export function FileSection({
  title,
  files,
  staged,
  open,
  onToggle,
  busy,
  run,
  onOpenChange,
  unsavedPaths,
  duplicateNames,
  revision,
  filtered,
  resolveFileIcon,
  headerAction,
  conflicted = false,
}: {
  title: string;
  files: GitWorkspaceFile[];
  staged: boolean;
  open?: boolean;
  onToggle?: () => void;
  busy: boolean;
  run: Run;
  unsavedPaths: readonly string[];
  duplicateNames: ReadonlySet<string>;
  revision: string;
  filtered: boolean;
  resolveFileIcon: (fileName: string) => string | null;
  headerAction?: ReactNode;
  conflicted?: boolean;
  onOpenChange: (change: ChangeEntry) => void;
}): React.JSX.Element {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(true);
  const isOpen = open ?? uncontrolledOpen;
  const bulkLabel = conflicted
    ? 'Mark all resolved'
    : staged
      ? filtered
        ? 'Unstage shown'
        : 'Unstage all'
      : filtered
        ? 'Stage shown'
        : 'Stage all';

  return (
    <section className={cardClass}>
      <div className="group/sec flex h-8 items-center justify-between gap-1 pl-2.5 pr-2 interactive-surface">
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={() => {
            if (onToggle) onToggle();
            else setUncontrolledOpen((value) => !value);
          }}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-compact-control py-0.5 text-left text-xs font-medium text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
        >
          <span className="flex size-3.5 shrink-0 items-center justify-center">
            <Icon icon={isOpen ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
          </span>
          <span className="truncate">
            {title} <span className="sr-only">({files.length})</span>
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-0.5">
          <div
            className={`flex items-center gap-0.5 transition-opacity duration-(--duration-fast) ${
              isOpen
                ? 'opacity-80 group-hover/sec:opacity-100'
                : 'opacity-0 group-hover/sec:opacity-100 group-focus-within/sec:opacity-100'
            }`}
          >
            {headerAction}
            {files.length > 0 && (
              <CompactIconAction
                label={bulkLabel}
                icon={conflicted ? CheckCheck : staged ? Minus : NewGlyph}
                disabled={busy || (!staged && files.every((file) => unsavedPaths.includes(file.path)))}
                onClick={() =>
                  void run({
                    kind: staged ? 'unstage' : 'stage',
                    paths: files
                      .filter((file) => staged || !unsavedPaths.includes(file.path))
                      .map((file) => file.path),
                  })
                }
              />
            )}
          </div>
          <span
            aria-hidden="true"
            className="ml-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-pill bg-muted px-1.5 tabular-nums type-micro text-muted-foreground"
          >
            {files.length}
          </span>
        </div>
      </div>
      <div hidden={!isOpen} className="border-t border-border">
        {filtered && files.length === 0 ? (
          <p className="px-2.5 py-1.5 text-xs text-muted-foreground">No matching files.</p>
        ) : (
          <div className="divide-rows">
            {files.map((file) => (
              <ChangedFileRow
                key={`${file.path}:${revision}`}
                file={file}
                staged={staged}
                conflicted={conflicted}
                busy={busy}
                unsaved={unsavedPaths.includes(file.path)}
                showFolderHint={duplicateNames.has(file.path.slice(file.path.lastIndexOf('/') + 1))}
                resolveFileIcon={resolveFileIcon}
                run={run}
                onOpenChange={onOpenChange}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
