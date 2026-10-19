import { projectNameOf } from '../model/project-labels.js';
import type { MemoryCandidateRecord, ProjectSummary } from '../model/types.js';
import { CandidateReviewCard } from './CandidateReviewCard.js';

export interface CandidateRowsProps {
  candidates: readonly MemoryCandidateRecord[];
  projects: readonly ProjectSummary[];
  /** `null` is the all-projects view, where each row carries its project's name. */
  projectId: string | null | undefined;
  onOpenCandidate: (candidateId: string) => void;
  /** Off where the surrounding card already names the level. */
  showLevel?: boolean;
}

/**
 * Suggested lessons as one continuous run of rows. Across projects each row carries
 * its project as a token, so the list is never cut into titled fragments.
 */
export function CandidateRows({
  candidates,
  projects,
  projectId,
  onOpenCandidate,
  showLevel,
}: CandidateRowsProps): React.JSX.Element {
  return (
    <>
      {candidates.map((candidate) => (
        <CandidateReviewCard
          key={candidate.id}
          candidate={candidate}
          projectName={projectId === null ? projectNameOf(projects, candidate.scope_id) : null}
          showLevel={showLevel}
          onClick={() => onOpenCandidate(candidate.id)}
        />
      ))}
    </>
  );
}
