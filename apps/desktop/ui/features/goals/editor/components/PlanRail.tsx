import type { PlanDetail } from '../../model/contracts.js';
import type { CanvasHeading } from '../../../workspace/documents/canvas/public.js';
import { PlanProperties } from './PlanProperties.js';
import { PlanRailAccordion, PlanRailGroup } from '../../inspector/PlanRailGroup.js';
import { PlanReviewGroup } from '../review/PlanReviewGroup.js';

/** The Plan inspector's Properties, Comments, and one Review launch action. */
export function PlanRail({
  detail,
  displayNameOf,
  comments,
  draft,
  headings,
  activeHeading,
  onSelectHeading,
  onRequestReview,
  className = '',
}: {
  detail: PlanDetail;
  displayNameOf: (userId: string | undefined) => string;
  comments: React.ReactNode;
  draft: string;
  headings: readonly CanvasHeading[];
  activeHeading: string | null;
  onSelectHeading: (address: string) => void;
  onRequestReview: () => void;
  className?: string;
}): React.JSX.Element {
  const { plan } = detail;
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
        <PlanRailGroup storageKey={`plan:${plan.id}:review`} title="Review">
          <PlanReviewGroup onReview={onRequestReview} />
        </PlanRailGroup>
      </PlanRailAccordion>
    </aside>
  );
}
