import React from 'react';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { SettingsButton } from '../../settings/public.js';
import { CheckGlyph } from '../../../components/icons/index.js';
import { CandidateReviewCard } from '../components/CandidateReviewCard.js';
import { CandidateRows } from '../components/CandidateRows.js';
import { LowConfidenceSection } from '../components/LowConfidenceSection.js';
import { MemoryCollapsibleProjectGroup } from '../components/MemoryCollapsibleProjectGroup.js';
import { MemoryEmptyState } from '../components/MemoryEmptyState.js';
import { MemoryListSkeleton } from '../components/MemoryListSkeleton.js';
import { ReviewToolbar } from '../components/ReviewToolbar.js';
import type { ReviewView } from '../components/ReviewViewSwitch.js';
import { confidenceRank, isLowConfidence } from '../model/candidate-confidence.js';
import { groupByMemoryProject } from '../model/project-groups.js';
import type { MemoryCandidateRecord, ProjectSummary } from '../model/types.js';

export interface ReviewQueueScreenProps {
  projectSelector?: React.ReactNode;
  candidates: MemoryCandidateRecord[];
  projects?: readonly ProjectSummary[];
  projectId?: string | null;
  activeProjectName?: string | null;
  loading: boolean;
  loadingMore?: boolean;
  hasMore?: boolean;
  error?: string | null;
  onRetry?: () => void;
  onLoadMore?: () => void;
  onOpenCandidate: (candidateId: string) => void;
  onViewMemories: () => void;
  onViewChange: (view: ReviewView) => void;
}

export function ReviewQueueScreen({
  projectSelector,
  candidates,
  projects = [],
  projectId,
  activeProjectName,
  loading,
  loadingMore = false,
  hasMore = false,
  error,
  onRetry,
  onLoadMore,
  onOpenCandidate,
  onViewMemories,
  onViewChange,
}: ReviewQueueScreenProps): React.JSX.Element {
  const toolbar = <ReviewToolbar projectSelector={projectSelector} view="suggested" onViewChange={onViewChange} />;

  if (loading && candidates.length === 0) {
    return (
      <div className="flex flex-1 flex-col gap-5">
        {toolbar}
        <MemoryListSkeleton rows={4} hasIcon={false} />
      </div>
    );
  }

  if (error && candidates.length === 0) {
    return (
      <div className="flex flex-1 flex-col gap-5">
        {toolbar}
        <ErrorNotice
          title="Could not load review list"
          description={error}
          action={onRetry ? { label: 'Try again', onClick: onRetry } : undefined}
        />
        <MemoryEmptyState
          icon={CheckGlyph}
          title="Review list unavailable"
          description="Suggested lessons couldn't be loaded right now."
          action={onRetry ? <SettingsButton label="Try again" variant="secondary" onClick={onRetry} /> : undefined}
        />
      </div>
    );
  }

  const lowConfidence = candidates.filter(isLowConfidence);
  // Array.sort is stable, so suggestions keep their order within a band.
  const confident = candidates
    .filter((candidate) => !isLowConfidence(candidate))
    .sort((a, b) => confidenceRank(a) - confidenceRank(b));

  const groups = groupByMemoryProject(
    confident.map((candidate) => ({
      candidate,
      projectId: candidate.scope_kind === 'project' ? candidate.scope_id ?? null : null,
    })),
    projects,
    projectId,
    activeProjectName,
  );

  return (
    <div className="flex flex-1 flex-col gap-6 [&>section]:mt-0">
      {toolbar}
      {candidates.length > 0 ? (
        <>
          {confident.length > 0 ? (
            <div className="flex flex-col gap-5">
              {groups.map((group) => (
                <MemoryCollapsibleProjectGroup
                  key={group.projectId === null ? 'global' : `project:${group.name.toLocaleLowerCase()}`}
                  name={group.name}
                  count={group.items.length}
                  isGlobal={group.projectId === null}
                >
                  {group.items.map(({ candidate }) => (
                    <CandidateReviewCard
                      key={candidate.id}
                      candidate={candidate}
                      onClick={() => onOpenCandidate(candidate.id)}
                    />
                  ))}
                </MemoryCollapsibleProjectGroup>
              ))}
            </div>
          ) : (
            <p className="type-caption text-muted-foreground">Only Low lessons are waiting.</p>
          )}
          {lowConfidence.length > 0 ? (
            <LowConfidenceSection count={lowConfidence.length} incomplete={hasMore}>
              <CandidateRows candidates={lowConfidence} projects={projects} projectId={projectId} onOpenCandidate={onOpenCandidate} showLevel={false} />
            </LowConfidenceSection>
          ) : null}
        </>
      ) : (
        <MemoryEmptyState
          icon={CheckGlyph}
          title="Nothing needs review"
          description="New proposals from coding agents and saved trajectories will appear here for your review and approval."
          action={<SettingsButton label="View approved memories" variant="secondary" onClick={onViewMemories} />}
        />
      )}
      {error && candidates.length > 0 ? (
        <div className="flex items-center justify-between gap-3">
          <ErrorNotice
            title="Memory is unavailable right now."
            action={onRetry ? { label: 'Try again', onClick: onRetry } : undefined}
          />
          <p className="type-caption text-muted-foreground">No items available.</p>
          {onRetry ? <SettingsButton label="Try again" variant="secondary" onClick={onRetry} /> : null}
        </div>
      ) : null}
      {hasMore && onLoadMore ? (
        <div className="flex justify-center pt-2">
          <SettingsButton label="Load more" variant="quiet" busy={loadingMore} disabled={loading} onClick={onLoadMore} />
        </div>
      ) : null}
    </div>
  );
}
