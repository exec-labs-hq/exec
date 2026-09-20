import type { PlanDetail } from '../../model/contracts.js';
import type { CanvasHeading } from '../../../workspace/documents/canvas/public.js';
import { PlanProperties } from './PlanProperties.js';
import { PlanRailAccordion, PlanRailGroup } from '../../inspector/PlanRailGroup.js';
import { PlanReviewGroup } from '../review/PlanReviewGroup.js';
import type { PlanAgent } from '../model/plan-agent.js';
import type { PlanReview } from '../hooks/usePlanReview.js';

/** The Plan inspector's Properties, Comments, and AI Reviews groups. */
export function PlanRail({
  detail,
  userId,
  hasBinding,
  agent,
  review,
  displayNameOf,
  comments,
  draft,
  headings,
  activeHeading,
  onSelectHeading,
  className = '',
}: {
  detail: PlanDetail;
  userId: string | undefined;
  hasBinding: boolean;
  agent: PlanAgent;
  review: PlanReview;
  displayNameOf: (userId: string | undefined) => string;
  comments: React.ReactNode;
  draft: string;
  headings: readonly CanvasHeading[];
  activeHeading: string | null;
  onSelectHeading: (address: string) => void;
  className?: string;
}): React.JSX.Element {
  const { plan } = detail;
  const isOwner = plan.ownerUserId === userId;
  const openFindings = detail.comments.filter(
    (comment) => comment.source === 'ai'
      && comment.planRevisionId === plan.confirmedPlanRevisionId
      && comment.state !== 'resolved',
  ).length;
  const canDraft = !agent.busy && hasBinding && !!agent.selectedAgent && !!agent.selectedModel;
  const propertiesKey = `plan:${plan.id}:properties`;

  return (
    <aside className={`flex min-h-0 flex-col overflow-hidden border-l border-border bg-sidebar/45 ${className}`}>
      <PlanRailAccordion
        className="flex min-h-0 flex-1 flex-col"
        defaultOpenKey={propertiesKey}
        fillAvailable
      >
        <PlanRailGroup storageKey={propertiesKey} title="Properties">
          <PlanProperties
            detail={detail}
            draft={draft}
            headings={headings}
            activeHeading={activeHeading}
            onSelectHeading={onSelectHeading}
            displayNameOf={displayNameOf}
          />
        </PlanRailGroup>
        {comments}
        {isOwner && (
          <PlanRailGroup
            storageKey={`plan:${plan.id}:ai-reviews`}
            title="AI Reviews"
            meta={openFindings > 0 ? <span className="type-micro text-muted-foreground">{openFindings}</span> : undefined}
          >
            <PlanReviewGroup
              detail={detail}
              review={review}
              hasBinding={hasBinding}
              canDraft={canDraft}
              onDraftFix={(commentId) => void agent.fixWithAI(commentId)}
              onDraftPlanUpdates={() => void agent.fixWithAI()}
            />
          </PlanRailGroup>
        )}
      </PlanRailAccordion>
    </aside>
  );
}
