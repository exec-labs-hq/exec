/**
 * The plan's facts, navigation, conversation, and AI review controls.
 *
 * One column, three stacked groups, in a fixed order: `Properties`, then
 * `Comments`, then `AI Reviews`. This is the only place a reviewer has to look.
 *
 * All three take turns: opening one closes the others. A 300px column has room
 * for one thing at a time, and three groups open at once turned the rail into a
 * scroll of its own, which is the state where nothing is findable. Taking turns
 * means the open group always owns the full remaining height and the two closed
 * headers cost 36px each.
 *
 * `Properties` is the plan's reference panel and carries navigation, so there
 * is no separate outline lane competing for the document's width. It is the
 * group that opens by default, because it is the only one that is useful before
 * you know what you are looking for.
 *
 * Human approval is deliberately absent. A plan is reviewed by talking about it
 * and resolving what was raised, so a comment thread is the only review
 * primitive and its state is the only verdict.
 */
import type { PlanDetail } from "../../../shared/plan-types.js";
import type { CanvasHeading } from "../../editor/canvas/index.js";
import { PlanProperties } from "./PlanProperties.js";
import { PlanRailAccordion, PlanRailGroup } from "./PlanRailGroup.js";
import { PlanReviewGroup } from "./PlanReviewGroup.js";
import type { PlanAgent } from "./usePlanAgent.js";
import type { PlanReview } from "./usePlanReview.js";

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
  className = "",
}: {
  detail: PlanDetail;
  userId: string | undefined;
  hasBinding: boolean;
  agent: PlanAgent;
  review: PlanReview;
  displayNameOf: (userId: string | undefined) => string;
  /** The comment column, composed by the page that owns the thread actions. */
  comments: React.ReactNode;
  /** The live document, which Contents and the Checklist mirror. */
  draft: string;
  headings: readonly CanvasHeading[];
  activeHeading: string | null;
  onSelectHeading: (address: string) => void;
  /** Lets the page hide the rail at narrow widths without a second layout. */
  className?: string;
}): React.JSX.Element {
  const { plan } = detail;
  const isOwner = plan.ownerUserId === userId;
  // AI comments stay in their own group rather than the human column: they carry
  // a severity and an action, so they are findings to triage, not a conversation.
  const openFindings = detail.comments.filter(
    (comment) => comment.source === "ai"
      && comment.planRevisionId === plan.confirmedPlanRevisionId
      && comment.state !== "resolved",
  ).length;
  const canDraft = !agent.busy && hasBinding && !!agent.selectedAgent && !!agent.selectedModel;
  const propertiesKey = `plan:${plan.id}:properties`;

  return (
    <aside
      className={`flex min-h-0 flex-col overflow-hidden border-l border-border bg-sidebar/45 ${className}`}
    >
      {/* One open slot shared by all three. The open body scrolls while the
          other two selectors remain visible at the bottom of the rail. */}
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
            meta={
              openFindings > 0 ? (
                <span className="type-micro text-muted-foreground">{openFindings}</span>
              ) : undefined
            }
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
