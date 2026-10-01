import { useState, type ReactNode } from 'react';
import { SettingsButton, SettingsError, SettingsGroup } from '../../settings/public.js';
import { MemoryGlyph, SearchGlyph } from '../../../components/icons/index.js';
import { MemoryEmptyState } from '../components/MemoryEmptyState.js';
import { MemoryRow } from '../components/MemoryRow.js';
import { MemoryConfirmDialog } from '../components/MemoryConfirmDialog.js';
import { MemoryListToolbar } from '../components/MemoryListToolbar.js';
import { MemoryListSkeleton } from '../components/MemoryListSkeleton.js';
import { memoryListEmptyCopy } from '../model/list-empty-state.js';
import { groupByMemoryProject } from '../model/project-groups.js';
import type { ProjectSummary } from '../model/types.js';
import { useMemoryArchive } from '../runtime/useMemoryArchive.js';
import { useMemoryList } from '../runtime/useMemoryList.js';

export interface MemorySearchScreenProps {
  userImageUrl?: string | null;
  projectSelector?: ReactNode;
  activeProjectId?: string | null;
  activeProjectName?: string | null;
  projects?: readonly ProjectSummary[];
  onOpenMemory: (memoryId: string, projectId: string | null) => void;
}

export function MemorySearchScreen({
  userImageUrl,
  projectSelector,
  activeProjectId,
  activeProjectName,
  projects = [],
  onOpenMemory,
}: MemorySearchScreenProps): React.JSX.Element {
  const list = useMemoryList({ activeProjectId });
  const archive = useMemoryArchive({
    onChanged: () => void list.refresh(),
  });
  const [pendingArchiveId, setPendingArchiveId] = useState<string | null>(null);
  const pendingArchive = list.memories.find((memory) => memory.id === pendingArchiveId);
  const isEmpty = list.memories.length === 0;
  const groups = activeProjectId === null
    ? groupByMemoryProject(
      list.memories.map((memory) => ({ memory, projectId: memory.scope_id ?? null })),
      projects,
    )
    : [{ projectId: activeProjectId, name: activeProjectName ?? 'Memories', items: list.memories.map((memory) => ({ memory, projectId: memory.scope_id ?? null })) }];
  const emptyCopy = memoryListEmptyCopy({
    status: list.status,
    query: list.query,
    counts: list.counts,
    projectName: activeProjectName,
  });
  const emptyAction = emptyCopy.action === 'clear_search'
    ? <SettingsButton label="Clear search" variant="secondary" onClick={() => list.setQuery('')} />
    : emptyCopy.action === 'show_archived'
      ? <SettingsButton label="Show archived" variant="secondary" onClick={() => list.setStatus('archived')} />
      : undefined;

  return (
    <div className="flex flex-1 flex-col gap-4 [&>section]:mt-0">
      <MemoryListToolbar
        projectSelector={projectSelector}
        query={list.query}
        onQueryChange={list.setQuery}
        status={list.status}
        counts={list.counts}
        onStatusChange={list.setStatus}
      />

      {list.error && !isEmpty && (
        <div className="flex items-center justify-between gap-3">
          <SettingsError message="Memory is unavailable right now." />
          <SettingsButton label="Retry" variant="secondary" onClick={() => void list.refresh()} />
        </div>
      )}

      {list.loading && isEmpty ? (
        <MemoryListSkeleton rows={4} hasIcon />
      ) : list.error && isEmpty ? (
        <MemoryEmptyState
          icon={MemoryGlyph}
          title="Could not load memories"
          description="Please try again."
          action={<SettingsButton label="Retry" variant="secondary" onClick={() => void list.refresh()} />}
        />
      ) : isEmpty ? (
        <MemoryEmptyState
          icon={emptyCopy.action === 'clear_search' ? SearchGlyph : MemoryGlyph}
          title={emptyCopy.title}
          description={emptyCopy.description}
          action={emptyAction}
        />
      ) : (
        groups.map((group) => (
          <SettingsGroup key={group.projectId ?? 'global'} title={group.name} note={String(group.items.length)}>
            {group.items.map(({ memory }) => (
              <MemoryRow
                key={memory.id}
                memory={memory}
                userImageUrl={userImageUrl}
                onOpen={() => onOpenMemory(memory.id, memory.scope_kind === 'project' ? memory.scope_id ?? null : null)}
                onArchive={() => {
                  setPendingArchiveId(memory.id);
                }}
                onRestore={() => {
                  void archive.restore(memory.id);
                }}
                busyAction={archive.busyAction}
              />
            ))}
          </SettingsGroup>
        ))
      )}
      {list.hasMore && (
        <div className="flex justify-center pt-2">
          <SettingsButton label="Load more" variant="quiet" busy={list.loadingMore} disabled={list.loading} onClick={() => void list.loadMore()} />
        </div>
      )}
      <MemoryConfirmDialog
        isOpen={pendingArchive !== undefined}
        title="Archive this memory?"
        description="Agents will stop seeing it and can't add it again. You can restore it any time."
        confirmLabel="Archive"
        isDanger={false}
        isBusy={archive.busyAction === 'archive'}
        error={archive.error}
        onConfirm={async () => {
          if (!pendingArchiveId) return;
          const result = await archive.archive(pendingArchiveId);
          if (result) setPendingArchiveId(null);
        }}
        onCancel={() => setPendingArchiveId(null)}
      />
    </div>
  );
}
