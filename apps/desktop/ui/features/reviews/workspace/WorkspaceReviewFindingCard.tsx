import { Icon } from '@astryxdesign/core/Icon';
import { LoadingIndicator } from '../../../components/LoadingIndicator.js';
import { ChevronRightGlyph } from '../../../components/icons/index.js';
import type { WorkspaceReviewFindingGroup } from '../../../entities/workspace/model/review.js';
import { ReviewFindingContent } from '../components/ReviewFindingContent.js';
import { lineRange, middleTruncate } from './review-rail-model.js';

/** Opens the immutable source belonging to one review-finding group. */
export function WorkspaceReviewFindingCard({ finding, opening, disabled, onOpenFinding, labelFor }: {
  finding: WorkspaceReviewFindingGroup;
  opening: boolean;
  disabled: boolean;
  onOpenFinding: (finding: WorkspaceReviewFindingGroup) => void;
  labelFor: (harnessId: string) => string;
}): React.JSX.Element {
  const range = lineRange(finding);
  const location = finding.path ? `${middleTruncate(finding.path)}${range ? `:${range}` : ''}` : null;
  return <li className="min-w-0"><article className="w-full min-w-0 rounded-compact-control border border-border bg-card px-3 py-2.5">
    <ReviewFindingContent group={finding} labelFor={labelFor} />
    <button type="button" id={`workspace-review-finding:${finding.id}`} disabled={disabled} aria-busy={opening || undefined} aria-label={`Open reviewed source: ${finding.representative.title}`} title="Open reviewed source" onClick={() => onOpenFinding(finding)} className="mt-2 flex w-full min-w-0 items-center gap-1.5 rounded-sm text-left text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70">
      {location && <span title={finding.path ?? undefined} className="min-w-0 flex-1 truncate font-mono type-micro">{location}</span>}
      <span className="ml-auto shrink-0">{opening ? <LoadingIndicator size="sm" label="Opening finding" visuallyHidden /> : <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />}</span>
    </button>
  </article></li>;
}
