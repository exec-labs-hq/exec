import React from 'react';
import { SearchGlyph } from '../../../components/icons/index.js';
import {
  SettingsButton,
  SettingsError,
  SettingsGroup,
} from '../../settings/public.js';
import { TrajectoryListRow } from '../components/TrajectoryListRow.js';
import { TrajectoryListToolbar } from '../components/TrajectoryListToolbar.js';
import { MemoryListSkeleton } from '../components/MemoryListSkeleton.js';
import { MemoryEmptyState } from '../components/MemoryEmptyState.js';
import { sessionCountLabel } from '../model/session-count.js';
import { groupByMemoryProject, type MemoryProjectGroup } from '../model/project-groups.js';
import { useLatestCallback } from '../runtime/useLatestCallback.js';
import { useTrajectoryList } from '../runtime/useTrajectoryList.js';
import type { ProjectSummary, TrajectoryRecord } from '../model/types.js';
import type { ProcessingItem } from '../model/processing.js';

export interface TrajectoryListScreenProps {
  projectSelector?: React.ReactNode;
  activeProjectId?: string | null;
  activeProjectName?: string | null;
  projects?: readonly ProjectSummary[];
  processingItems?: readonly ProcessingItem[];
  onOpenTrajectory: (trajectoryId: string) => void;
  onProcess?: (trajectoryId: string) => void;
}

interface TrajectoryProjectItem {
  trajectory: TrajectoryRecord;
  projectId: string | null;
}

export function TrajectoryListScreen({
  projectSelector,
  activeProjectId,
  activeProjectName,
  projects = [],
  processingItems = [],
  onOpenTrajectory,
  onProcess,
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
  const process = useLatestCallback((trajectoryId: string) => onProcess?.(trajectoryId));
  const canProcess = onProcess !== undefined;
  const trajectoryItems: TrajectoryProjectItem[] = trajectories.map((trajectory) => ({
    trajectory,
    projectId: trajectory.project_id ?? null,
  }));
  const projectGroups: MemoryProjectGroup<TrajectoryProjectItem>[] = activeProjectId === null
    ? groupByMemoryProject(trajectoryItems, projects)
    : grouped.map(({ group, trajectories: items }) => ({
      projectId: activeProjectId ?? null,
      name: group,
      items: items.map((trajectory) => ({ trajectory, projectId: trajectory.project_id ?? null })),
    }));
  const processingByTrajectory = new Map(
    processingItems
      .filter((item) => item.trajectory_id)
      .map((item) => [item.trajectory_id!, item]),
  );

  return (
    <div className="flex flex-1 flex-col gap-5 [&>section]:mt-0">
      <TrajectoryListToolbar
        projectSelector={projectSelector}
        query={searchQuery}
        onQueryChange={setSearchQuery}
        agentFilter={agentFilter}
        onAgentFilterChange={setAgentFilter}
      />

      {/* Date-grouped Trajectories, Loading Skeleton, or Centered Empty State */}
      {error ? (
        <div className="flex items-center justify-between gap-3">
          <SettingsError message="Memory is unavailable right now." />
          <SettingsButton label="Try again" variant="secondary" onClick={() => void refresh()} />
        </div>
      ) : projectGroups.length > 0 ? (
        projectGroups.map((group, index) => (
          <SettingsGroup
            key={`${group.projectId ?? 'global'}:${group.name}`}
            title={group.name}
            // Newest first: only the last date group can still grow. Project groups interleave.
            note={sessionCountLabel(
              group.items.length,
              hasMore && (activeProjectId === null || index === projectGroups.length - 1),
            )}
          >
            {group.items.map(({ trajectory: t }) => (
              <TrajectoryListRow
                key={t.id}
                trajectory={t}
                projectName={activeProjectName}
                processingState={processingByTrajectory.get(t.id)?.state}
                onOpen={open}
                onProcess={canProcess ? process : undefined}
              />
            ))}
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
