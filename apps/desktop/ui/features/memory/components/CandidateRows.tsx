import { memoryProjectNamer } from '../model/project-groups.js';
import type { MemoryCandidateRecord, ProjectSummary } from '../model/types.js';
import { CandidateReviewCard } from './CandidateReviewCard.js';

export interface CandidateRowsProps {
  candidates: readonly MemoryCandidateRecord[];
  projects: readonly ProjectSummary[];
  /** `null` is the all-projects view, where each row names its own project. */
  projectId: string | null | undefined;
  onOpenCandidate: (candidateId: string) => void;
  /** Off where the surrounding card already names the level. */
  showLevel?: boolean;
}

/**
 * Suggested lessons as one continuous run of rows for a card that supplies its own
 * frame. Across projects the project is quiet metadata on each row, not a divider
 * that would cut the card into fragments.
 */
export function CandidateRows({
  candidates,
  projects,
  projectId,
  onOpenCandidate,
  showLevel,
}: CandidateRowsProps): React.JSX.Element {
  const nameOf = projectId === null ? memoryProjectNamer(projects) : null;
  return (
    <>
      {candidates.map((candidate) => (
        <CandidateReviewCard
          key={candidate.id}
          candidate={candidate}
          projectLabel={nameOf?.(candidate.scope_id ?? null)}
          showLevel={showLevel}
          onClick={() => onOpenCandidate(candidate.id)}
        />
      ))}
    </>
  );
}
