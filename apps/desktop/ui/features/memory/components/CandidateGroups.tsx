import { SettingsGroup } from '../../settings/public.js';
import { groupByMemoryProject } from '../model/project-groups.js';
import type { MemoryCandidateRecord, ProjectSummary } from '../model/types.js';
import { CandidateReviewCard } from './CandidateReviewCard.js';

export interface CandidateGroupsProps {
  candidates: readonly MemoryCandidateRecord[];
  projects: readonly ProjectSummary[];
  /** `null` is the all-projects view, grouped by project; otherwise one titled group. */
  projectId: string | null | undefined;
  singleGroupTitle: string;
  onOpenCandidate: (candidateId: string) => void;
}

/** Suggested lessons as titled groups, one per project in the all-projects view. */
export function CandidateGroups({
  candidates,
  projects,
  projectId,
  singleGroupTitle,
  onOpenCandidate,
}: CandidateGroupsProps): React.JSX.Element {
  const items = candidates.map((candidate) => ({ candidate, projectId: candidate.scope_id ?? null }));
  const groups = projectId === null
    ? groupByMemoryProject(items, projects)
    : [{ projectId, name: singleGroupTitle, items }];
  return (
    <>
      {groups.map((group) => (
        <SettingsGroup
          key={group.projectId ?? 'global'}
          title={group.name}
          note={`${group.items.length} suggested ${group.items.length === 1 ? 'lesson' : 'lessons'}`}
        >
          {group.items.map(({ candidate }) => (
            <CandidateReviewCard
              key={candidate.id}
              candidate={candidate}
              onClick={() => onOpenCandidate(candidate.id)}
            />
          ))}
        </SettingsGroup>
      ))}
    </>
  );
}
