import React, { useMemo } from 'react';
import { SearchGlyph } from '../../../components/icons/index.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import {
  SettingsButton,
  SettingsError,
  SettingsGroup,
} from '../../settings/public.js';
import { TrajectoryListRow } from '../components/TrajectoryListRow.js';
import { TrajectoryListToolbar } from '../components/TrajectoryListToolbar.js';
import { MemoryListSkeleton } from '../components/MemoryListSkeleton.js';
import { MemoryEmptyState } from '../components/MemoryEmptyState.js';
import { projectNameOf } from '../model/project-labels.js';
import { useChatProcessing } from '../runtime/useChatProcessing.js';
import { useLatestCallback } from '../runtime/useLatestCallback.js';
import { useTrajectoryList } from '../runtime/useTrajectoryList.js';
import type { ProjectSummary } from '../model/types.js';
import { processingById } from '../model/chat-processing.js';
import { listProcessLabel } from '../model/processing-view.js';

export interface TrajectoryListScreenProps {
  projectSelector?: React.ReactNode;
  activeProjectId?: string | null;
  projects?: readonly ProjectSummary[];
  onOpenTrajectory: (trajectoryId: string) => void;
}

export function TrajectoryListScreen({
  projectSelector,
  activeProjectId,
  projects = [],
  onOpenTrajectory,
}: TrajectoryListScreenProps): React.JSX.Element {
  const {
    trajectories,
    grouped,
    loading,
    error,
    refresh,
    hasMore,
    loadMore,
    searchQuery,
    setSearchQuery,
    agentFilter,
    setAgentFilter,
  } = useTrajectoryList({ activeProjectId });
  // Rows are memoized, so they must not see a new handler each time the parent re-renders.
  const open = useLatestCallback((trajectoryId: string) => onOpenTrajectory(trajectoryId));
  const loadedProcessing = useMemo(() => processingById(trajectories), [trajectories]);
  const chats = useChatProcessing({ loaded: loadedProcessing });
  const process = useLatestCallback((trajectoryId: string) => void chats.process(trajectoryId));

  return (
    <div className="flex flex-1 flex-col gap-5 [&>section]:mt-0">
      <TrajectoryListToolbar
        projectSelector={projectSelector}
        query={searchQuery}
        onQueryChange={setSearchQuery}
        agentFilter={agentFilter}
        onAgentFilterChange={setAgentFilter}
      />

      {chats.error && <ErrorNotice title={chats.error} onDismiss={chats.clearError} />}

      {/* Trajectories grouped by day, a loading skeleton, or an empty state */}
      {error ? (
        <>
          <SettingsError
            message="Memory is unavailable right now."
            action={{ label: 'Try again', onClick: () => refresh() }}
          />
          <MemoryEmptyState
            icon={SearchGlyph}
            title="Trajectories unavailable"
            description="Sessions couldn't be loaded right now."
            action={<SettingsButton label="Try again" variant="secondary" onClick={() => void refresh()} />}
          />
        </>
      ) : grouped.length > 0 ? (
        grouped.map(({ group, trajectories: items }) => (
          <SettingsGroup key={group} title={group}>
            {items.map((t) => {
              const processing = chats.current(t.id);
              return (
                <TrajectoryListRow
                  key={t.id}
                  trajectory={t}
                  projectName={activeProjectId === null ? projectNameOf(projects, t.project_id) : undefined}
                  processing={processing}
                  pending={chats.pendingId === t.id}
                  disabled={chats.pendingId !== null && Boolean(processing && listProcessLabel(processing))}
                  onOpen={open}
                  onProcess={process}
                />
              );
            })}
          </SettingsGroup>
        ))
      ) : loading ? (
        <MemoryListSkeleton rows={5} hasIcon={true} />
      ) : (
        <MemoryEmptyState
          icon={SearchGlyph}
          title={searchQuery ? 'No matching trajectories found' : 'No trajectories recorded yet'}
          description={searchQuery
            ? 'Try clearing the search or changing the agent and project filters.'
            : 'Visible sessions from supported coding agents will appear here as synchronization progresses.'}
        />
      )}

      {/* Load more */}
      {hasMore && (
        <div className="flex justify-center pt-2">
          <SettingsButton
            label="Load more"
            variant="quiet"
            onClick={loadMore}
            busy={loading}
          />
        </div>
      )}
    </div>
  );
}
