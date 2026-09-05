import { Icon } from '@astryxdesign/core/Icon';
import { AiReviewGlyph } from '../../shared/icons.js';
import { ReviewFindingContent } from './ReviewFindingContent.js';
import type { WorkspaceReviewFindingGroup } from './workspace-review-finding-groups.js';
import type { ReviewFindingContext } from '../workspace-tabs.js';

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

/**
 * A pull-request-style annotation for one selected finding.
 *
 * It reads as a card because it is one: a bordered surface on the editor's own
 * background, with how serious the finding is, the finding itself, then the
 * single action it offers. Its radius is the compact-control radius the review
 * actions themselves use, so the card and its button read as one family, and
 * nothing is boxed off inside it - spacing does the separating.
 *
 * The border is the whole separation. It sits inline in a file, not above one,
 * so an elevation shadow would claim a depth it does not have - and on a light
 * background it reads as a smudge rather than a surface.
 *
 * The file and lines are deliberately absent. The card is pinned to the file a
 * person already has open, so restating its path is chrome that says nothing.
 *
 * A consensus finding renders every intact reviewer report inside this one
 * card. The visible grouping and the source-open action still use the first
 * report's durable id, so this remains presentation state rather than a new
 * stored review object.
 */
export function ReviewFindingAnnotation({
  finding,
  onFix,
}: {
  finding: ReviewFindingContext;
  onFix: (finding: ReviewFindingContext) => void;
}): React.JSX.Element {
  const group = findingGroup(finding);

  return (
    <section
      aria-label={group.reports.length > 1 ? `Review finding reported by ${group.reports.length} reviewers` : 'Review comment'}
      tabIndex={-1}
      // `exec-review-annotation` is the hook console.css uses to keep Monaco's
      // own blue focus outline off this card and its action. The card is
      // focused programmatically so assistive tech lands on the finding, and
      // its border already says where the finding is.
      className="exec-review-annotation w-full min-w-0 rounded-compact-control border border-border bg-card px-3 py-2.5"
    >
      <ReviewFindingContent group={group} />

      <div className="mt-2.5 flex shrink-0 justify-end">
        <button
          type="button"
          onClick={() => onFix(finding)}
          // Monaco paints a text cursor over its own content, so the one
          // control inside the view zone has to say it is a control.
          className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-compact-control bg-primary px-2.5 type-micro font-medium text-primary-foreground transition-colors duration-(--duration-fast) hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          <Icon icon={AiReviewGlyph} size="xsm" color="inherit" />
          Fix with AI
        </button>
      </div>
    </section>
  );
}
