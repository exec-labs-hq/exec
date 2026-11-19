import { useMemo, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { EmptyStateCard } from '../../../../components/EmptyStateCard.js';
import {
  CheckGlyph,
  SearchGlyph,
  WarningGlyph,
  XGlyph,
} from '../../../../components/icons/index.js';
import type { ChangeEntry } from '../../../../entities/workspace/model/files.js';
import type {
  GitWorkspaceAction,
  GitWorkspaceSnapshot,
} from '../../../../platform/tauri/git/source-control-types.js';
import { isConflicted, isStaged, isUnstaged } from '../model/files.js';
import { formatOperationTitle, splitFilePath } from '../model/format.js';
import { useMaterialFileIcons } from '../runtime/useMaterialFileIcons.js';
import { CommitComposer } from './CommitComposer.js';
import { ConfirmAction } from './ConfirmAction.js';
import { FileSection } from './FileSection.js';
import { Action, CompactIconAction } from './SourceControlControls.js';

type Run = (action: GitWorkspaceAction) => Promise<boolean>;
type FileGroupId = 'conflicts' | 'staged' | 'changes';

export function ChangesPane({
  snapshot,
  busy,
  run,
  onOpenChange,
  unsavedPaths = [],
}: {
  snapshot: GitWorkspaceSnapshot;
  busy: boolean;
  run: Run;
  onOpenChange: (change: ChangeEntry) => void;
  unsavedPaths?: readonly string[];
}): React.JSX.Element {
  const [filter, setFilter] = useState('');
  const [filterOpen, setFilterOpen] = useState(false);
  const resolveFileIcon = useMaterialFileIcons();

  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const file of snapshot.files) {
      const { name } = splitFilePath(file.path);
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    const duplicates = new Set<string>();
    for (const [name, count] of counts) {
      if (count > 1) duplicates.add(name);
    }
    return duplicates;
  }, [snapshot.files]);

  const staged = snapshot.files.filter(isStaged);
  const unstaged = snapshot.files.filter(isUnstaged);
  const conflicts = snapshot.files.filter(isConflicted);

  const fallbackGroup: FileGroupId =
    conflicts.length > 0 ? 'conflicts' : unstaged.length > 0 ? 'changes' : 'staged';
  const [selectedGroup, setSelectedGroup] = useState<FileGroupId | null | undefined>(undefined);
  const activeGroup: FileGroupId | null =
    selectedGroup === undefined
      ? fallbackGroup
      : selectedGroup === 'conflicts' && conflicts.length === 0
        ? fallbackGroup
        : selectedGroup === 'staged' && staged.length === 0 && conflicts.length === 0
          ? fallbackGroup
          : selectedGroup === 'changes' && unstaged.length === 0
            ? fallbackGroup
            : selectedGroup;

  const toggleGroup = (id: FileGroupId) =>
    setSelectedGroup(activeGroup === id ? null : id);

  const normalizedFilter = filter.trim().toLowerCase();
  const isFiltered = normalizedFilter.length > 0;
  const showFilterBar = filterOpen || isFiltered || snapshot.files.length >= 8;
  const matchesFilter = (path: string) =>
    !isFiltered || path.toLowerCase().includes(normalizedFilter);

  const filterToggle =
    !showFilterBar && snapshot.files.length > 1 ? (
      <CompactIconAction
        label="Filter changed files"
        icon={SearchGlyph}
        onClick={() => setFilterOpen(true)}
      />
    ) : null;

  return (
    <>
      <div className="px-2.5 pt-2">
        {snapshot.operation && (
          <section
            aria-label={formatOperationTitle(snapshot.operation)}
            className="mb-2 rounded-compact-control border border-warning/30 bg-card/80 p-2 shadow-inset-hairline"
          >
            <div className="mb-1 flex items-center gap-1.5">
              <span className="flex shrink-0 items-center text-warning">
                <Icon icon={WarningGlyph} size="xsm" color="inherit" />
              </span>
              <h3 className="min-w-0 truncate text-xs font-medium text-foreground">
                {formatOperationTitle(snapshot.operation)}
              </h3>
            </div>
            <p className="mb-1.5 text-xs leading-snug text-muted-foreground">
              {conflicts.length > 0
                ? `${conflicts.length} ${conflicts.length === 1 ? 'file needs' : 'files need'} attention. Resolve and stage each file to continue.`
                : 'Stage your resolutions, then continue.'}
            </p>
            <div className="grid grid-cols-2 gap-1.5">
              <Action
                disabled={busy || conflicts.length > 0}
                fullWidth
                onClick={() => void run({ kind: 'continueOperation' })}
              >
                Continue
              </Action>
              <ConfirmAction
                key={snapshot.revision}
                label="Abort"
                description={`Abort this ${snapshot.operation} and return to its previous state? Uncommitted resolutions may be lost.`}
                disabled={busy}
                fullWidth
                onConfirm={() => run({ kind: 'abortOperation' })}
              />
            </div>
          </section>
        )}

        <CommitComposer
          stagedCount={staged.length}
          hasConflicts={conflicts.length > 0}
          busy={busy}
          run={run}
        />

        {showFilterBar && (
          <div className="mb-2 flex h-6 items-center gap-1.5 rounded-compact-control border border-border bg-background px-2 transition-colors duration-(--duration-fast) focus-within:border-primary">
            <Icon icon={SearchGlyph} size="xsm" color="secondary" />
            <input
              aria-label="Filter changed files"
              placeholder="Filter files..."
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
            />
            {(filter.length > 0 || (filterOpen && snapshot.files.length < 8)) && (
              <button
                type="button"
                aria-label="Clear filter"
                onClick={() => {
                  setFilter('');
                  setFilterOpen(false);
                }}
                className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-compact-control text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground"
              >
                <Icon icon={XGlyph} size="xsm" color="inherit" />
              </button>
            )}
          </div>
        )}
      </div>

      {snapshot.files.length > 0 ? (
        <div className="border-b border-border">
          {conflicts.length > 0 && (
            <FileSection
              title="Conflicts"
              files={conflicts.filter((file) => matchesFilter(file.path))}
              staged={false}
              conflicted
              open={activeGroup === 'conflicts'}
              onToggle={() => toggleGroup('conflicts')}
              busy={busy}
              unsavedPaths={unsavedPaths}
              duplicateNames={duplicateNames}
              resolveFileIcon={resolveFileIcon}
              headerAction={filterToggle}
              run={run}
              onOpenChange={onOpenChange}
              revision={snapshot.revision}
              filtered={isFiltered}
            />
          )}
          {(staged.length > 0 || conflicts.length > 0) && (
            <FileSection
              title="Staged"
              files={staged.filter((file) => matchesFilter(file.path))}
              staged
              open={activeGroup === 'staged'}
              onToggle={() => toggleGroup('staged')}
              busy={busy}
              unsavedPaths={unsavedPaths}
              duplicateNames={duplicateNames}
              resolveFileIcon={resolveFileIcon}
              headerAction={conflicts.length === 0 ? filterToggle : null}
              revision={snapshot.revision}
              filtered={isFiltered}
              run={run}
              onOpenChange={onOpenChange}
            />
          )}
          {(unstaged.length > 0 || isFiltered) && (
            <FileSection
              title="Changes"
              files={unstaged.filter((file) => matchesFilter(file.path))}
              staged={false}
              open={activeGroup === 'changes'}
              onToggle={() => toggleGroup('changes')}
              busy={busy}
              unsavedPaths={unsavedPaths}
              duplicateNames={duplicateNames}
              resolveFileIcon={resolveFileIcon}
              headerAction={
                conflicts.length === 0 && staged.length === 0 ? filterToggle : null
              }
              revision={snapshot.revision}
              filtered={isFiltered}
              run={run}
              onOpenChange={onOpenChange}
            />
          )}
        </div>
      ) : (
        <div className="px-2.5">
          <EmptyStateCard
            variant="compact"
            icon={CheckGlyph}
            title="Working tree clean"
            description="Modified and untracked files will appear here."
          />
        </div>
      )}
    </>
  );
}
