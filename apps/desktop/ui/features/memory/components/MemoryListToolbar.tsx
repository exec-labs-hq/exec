import { useState, type ReactNode } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { FolderGlyph, NewGlyph, SearchGlyph, XGlyph } from '../../../components/icons/index.js';
import { SettingsButton } from '../../settings/public.js';
import type { MemoryListCounts, MemoryListStatus, ProjectSummary } from '../model/types.js';
import { MemoryNewProjectModal } from './MemoryNewProjectModal.js';
import { MemoryStatusFilter } from './MemoryStatusFilter.js';

export interface MemoryListToolbarProps {
  projectSelector?: ReactNode;
  query: string;
  onQueryChange: (query: string) => void;
  status: MemoryListStatus;
  counts?: MemoryListCounts | null;
  onStatusChange: (status: MemoryListStatus) => void;
  onCreateMemory?: () => void;
  onProjectCreated?: (project: ProjectSummary) => void;
  isCreating?: boolean;
}

export function MemoryListToolbar({
  projectSelector,
  query,
  onQueryChange,
  status,
  counts,
  onStatusChange,
  onCreateMemory,
  onProjectCreated,
  isCreating = false,
}: MemoryListToolbarProps): React.JSX.Element {
  const [newProjectOpen, setNewProjectOpen] = useState(false);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {projectSelector}
          <SettingsButton
            label="New project"
            icon={FolderGlyph}
            variant="secondary"
            onClick={() => setNewProjectOpen(true)}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <MemoryStatusFilter value={status} counts={counts} onChange={onStatusChange} />
          {onCreateMemory && (
            <SettingsButton
              label="New memory"
              icon={NewGlyph}
              variant="primary"
              onClick={onCreateMemory}
              disabled={isCreating}
            />
          )}
        </div>
      </div>
      <div className="relative flex min-w-0 flex-1 items-center">
        <span className="pointer-events-none absolute left-3 text-muted-foreground">
          <Icon icon={SearchGlyph} size="xsm" color="inherit" />
        </span>
        <input
          type="search"
          aria-label="Search memories"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder="Search errors, files, commands, or tools..."
          spellCheck={false}
          className="h-9 w-full appearance-none rounded-sm border border-border bg-card pl-9 pr-8 [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden type-caption text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
        />
        {query && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => onQueryChange('')}
            className="absolute right-2 rounded-sm p-1 text-muted-foreground interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Icon icon={XGlyph} size="xsm" color="inherit" />
          </button>
        )}
      </div>
      <MemoryNewProjectModal
        open={newProjectOpen}
        onClose={() => setNewProjectOpen(false)}
        onCreated={(project) => onProjectCreated?.(project)}
      />
    </div>
  );
}
