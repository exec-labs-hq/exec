import { Icon } from '@astryxdesign/core/Icon';

import type { WorkspaceReviewFindingGroup } from '../../../entities/workspace/model/review.js';
import type { ReviewFindingContext } from '../../../entities/workspace-tab/model/types.js';
import { AiReviewGlyph } from '../../../components/icons/index.js';
import { ReviewFindingContent } from './ReviewFindingContent.js';

function findingGroup(finding: ReviewFindingContext): WorkspaceReviewFindingGroup {
  if (finding.group) return finding.group;
  const { comment } = finding;
  return {
    id: `review-group:${comment.id}`,
    reports: [comment],
    representative: comment,
    path: comment.path,
    startLine: comment.startLine,
    endLine: comment.endLine,
    severity: comment.severity,
  };
}

/** A review-finding annotation fixed to a Workspace diff's validated source range. */
export function ReviewFindingAnnotation({ finding, onFix }: {
  finding: ReviewFindingContext;
  onFix: (finding: ReviewFindingContext) => void;
}): React.JSX.Element {
  const group = findingGroup(finding);
  return <section aria-label={group.reports.length > 1 ? `Review finding reported by ${group.reports.length} reviewers` : 'Review comment'} tabIndex={-1}
    className="exec-review-annotation w-full min-w-0 rounded-compact-control border border-border bg-card px-3 py-2.5">
    <ReviewFindingContent group={group} />
    <div className="mt-2.5 flex shrink-0 justify-end"><button type="button" onClick={() => onFix(finding)}
      className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-compact-control bg-primary px-2.5 type-micro font-medium text-primary-foreground transition-colors duration-(--duration-fast) hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70">
      <Icon icon={AiReviewGlyph} size="xsm" color="inherit" />
      Fix with AI
    </button></div>
  </section>;
}
