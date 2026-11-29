import { useState, type ReactNode } from 'react';
import { SettingsButton, SettingsError } from '../../settings/public.js';
import { MemoryGlyph, SearchGlyph } from '../../../components/icons/index.js';
import { showErrorToast } from '../../../components/toast.js';
import { MemoryCollapsibleProjectGroup } from '../components/MemoryCollapsibleProjectGroup.js';
import { MemoryCreatePanel } from '../components/MemoryCreatePanel.js';
import { MemoryEmptyState } from '../components/MemoryEmptyState.js';
import { MemoryRow } from '../components/MemoryRow.js';
import { MemoryConfirmDialog } from '../components/MemoryConfirmDialog.js';
import { MemoryListToolbar } from '../components/MemoryListToolbar.js';
import { MemoryListSkeleton } from '../components/MemoryListSkeleton.js';
import { memoryListEmptyCopy } from '../model/list-empty-state.js';
import { groupByMemoryProject } from '../model/project-groups.js';
import type { MemoryRecord, ProjectSummary } from '../model/types.js';
import { useMemoryArchive } from '../runtime/useMemoryArchive.js';
import { useMemoryCreate } from '../runtime/useMemoryCreate.js';
import { useMemoryList } from '../runtime/useMemoryList.js';
import { useMemoryConflictRecovery } from '../runtime/useMemoryConflictRecovery.js';

export interface MemorySearchScreenProps {
  userImageUrl?: string | null;
  projectSelector?: ReactNode;
  activeProjectId?: string | null;
  activeProjectName?: string | null;
  projects?: readonly ProjectSummary[];
  onSelectProject?: (projectId: string | null) => void;
  onProjectCreated?: (project: ProjectSummary) => void;
  onMemoryCreated?: (memory: MemoryRecord) => void;
  onOpenMemory: (memoryId: string, projectId: string | null) => void;
}
export function MemorySearchScreen({
  userImageUrl,
  projectSelector,
  activeProjectId,
  activeProjectName,
  projects = [],
  onSelectProject,
  onProjectCreated,
  onMemoryCreated,
  onOpenMemory,
}: MemorySearchScreenProps): React.JSX.Element {
  const list = useMemoryList({ activeProjectId });
  const create = useMemoryCreate({
    activeProjectId,
    status: list.status,
    query: list.query,
    setStatus: list.setStatus,
    setQuery: list.setQuery,
    refreshList: list.refresh,
    onSelectProject,
    onMemoryCreated,
  });
  const [pendingArchive, setPendingArchive] = useState<MemoryRecord | null>(null);
  const recovery = useMemoryConflictRecovery(async () => { await list.refresh(); archive.clearError(); });
  const archive = useMemoryArchive({
    onChanged: () => void list.refresh(),
    onError: (cause) => { recovery.capture(cause); setPendingArchive(null); },
  });
  const isEmpty = list.memories.length === 0;
  // A project filter also returns personal lessons; headings describe each note's own scope.
  const groups = groupByMemoryProject(
    list.memories.map((memory) => ({
      memory,
      projectId: memory.scope_kind === 'project' ? memory.scope_id ?? null : null,
      path: memory.path,
    })),
    projects,
    activeProjectId,
    activeProjectName,
  );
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
        onCreateMemory={create.openCreate}
        onProjectCreated={onProjectCreated}
        isCreating={create.isCreating}
      />
      {create.isCreating && (
        <MemoryCreatePanel
          activeProjectId={activeProjectId}
          activeProjectName={activeProjectName}
          projects={projects}
          onCancel={create.closeCreate}
          onCreated={create.handleCreated}
        />
      )}
      {archive.error && !pendingArchive && <SettingsError message={archive.error} />}
      {recovery.needsRead && (
        <SettingsButton
          label="Read latest memories"
          variant="secondary"
          busy={recovery.reading}
          onClick={() => {
            void recovery.refresh().catch(() => {
              showErrorToast("Couldn't read latest memories. Try again.", 'memory:read-latest');
            });
          }}
        />
      )}

      {list.error && !isEmpty && (
        <SettingsError
          message="Memory is unavailable right now."
          action={{ label: 'Try again', onClick: () => list.refresh() }}
        />
      )}

      {list.loading && isEmpty ? (
        <MemoryListSkeleton rows={4} hasIcon />
      ) : list.error && isEmpty ? (
        <>
          <SettingsError
            title="Could not load memories"
            message="Memory is unavailable right now."
            action={{ label: 'Try again', onClick: () => list.refresh() }}
          />
          <MemoryEmptyState
            icon={MemoryGlyph}
            title="Memories unavailable"
            description="Saved memories couldn't be loaded right now."
            action={<SettingsButton label="Try again" variant="secondary" onClick={() => void list.refresh()} />}
          />
        </>
      ) : isEmpty ? (
        <MemoryEmptyState
          icon={emptyCopy.action === 'clear_search' ? SearchGlyph : MemoryGlyph}
          title={emptyCopy.title}
          description={emptyCopy.description}
          action={emptyAction}
        />
      ) : (
        <div className="flex flex-col gap-5">
          {groups.map((group) => (
            <MemoryCollapsibleProjectGroup
              key={group.projectId === null ? 'global' : `project:${group.name.toLocaleLowerCase()}`}
              name={group.name}
              count={group.items.length}
              isGlobal={group.projectId === null}
            >
              {group.items.map(({ memory }) => (
                <MemoryRow
                  key={memory.id}
                  memory={memory}
                  userImageUrl={userImageUrl}
                  onOpen={() => onOpenMemory(memory.id, memory.scope_kind === 'project' ? memory.scope_id ?? null : null)}
                  onArchive={() => {
                    if (recovery.needsRead || recovery.reading) return;
                    setPendingArchive(memory);
                  }}
                  onRestore={() => {
                    if (recovery.needsRead || recovery.reading) return;
                    void archive.restore(memory.id, memory.read_ref);
                  }}
                  busyAction={archive.busyAction}
                />
              ))}
            </MemoryCollapsibleProjectGroup>
          ))}
        </div>
      )}
      {list.hasMore && (
        <div className="flex justify-center pt-2">
          <SettingsButton label="Load more" variant="quiet" busy={list.loadingMore} disabled={list.loading} onClick={() => void list.loadMore()} />
        </div>
      )}
      <MemoryConfirmDialog
        isOpen={pendingArchive !== null}
        title="Archive this memory?"
        description="Agents will stop seeing it and can't add it again. You can restore it any time."
        confirmLabel="Archive"
        isDanger={false}
        isBusy={archive.busyAction === 'archive'}
        error={archive.error}
        onConfirm={async () => {
          if (!pendingArchive) return;
          const result = await archive.archive(pendingArchive.id, pendingArchive.read_ref);
          if (result) setPendingArchive(null);
        }}
        onCancel={() => setPendingArchive(null)}
      />
    </div>
  );
}
