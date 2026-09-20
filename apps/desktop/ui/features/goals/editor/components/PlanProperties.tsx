/** Final Plan editor properties presentation.
 * Properties: the plan's reference panel.
 *
 * This is the first group in the rail, and it is the only one that is useful
 * before you know what you are looking for, so it is the one that is open.
 *
 * It runs four subgroups in a fixed order - facts, then navigation, then
 * progress, then document metadata - which is the order a person asks for them:
 * what is this, where do I go, how far along is it, what else is in the file.
 *
 * The facts are only what this surface cannot already tell you. Repository and
 * plan key live in the header breadcrumb, one glance away and always visible,
 * so repeating them here spent four rows of a narrow column restating what was
 * already on screen.
 *
 * Confirmation state is deliberately absent too. It is a transition, not a
 * property, and the header's status slot already reports it with the precedence
 * that surface owns. A second copy would be one more thing to keep in agreement
 * for no new information.
 */
import { Tooltip } from "@astryxdesign/core/Tooltip";
import type { PlanDetail } from '../../model/contracts.js';
import type { CanvasHeading } from '../../../workspace/documents/canvas/public.js';
import { PlanAuthorMark, PlanPriorityGlyph, PlanStatusGlyph } from '../../board/PlanBoardGlyphs.js';
import { planStatusMeta } from '../../model/status.js';
import { usePlanWorkFor } from '../../workspace/runtime/ActivePlanWorkContext.js';
import { PlanChecklist } from '../../inspector/PlanChecklist.js';
import { PlanContents } from "./PlanContents.js";
import { PlanRailRow, PlanRailSubsection } from '../../inspector/PlanRailGroup.js';
import { parseFrontmatter, planTimestamp } from '../model/plan-facts.js';

/** A fact whose value is a timestamp, with the exact value on hover. */
function TimestampRow({
  label,
  iso,
}: {
  label: string;
  iso: string | undefined;
}): React.JSX.Element | null {
  const stamp = planTimestamp(iso);
  if (!stamp) return null;
  return (
    <PlanRailRow label={label}>
      <Tooltip content={stamp.exact} hasHoverIndication={false}>
        <span className="truncate">{stamp.label}</span>
      </Tooltip>
    </PlanRailRow>
  );
}

export function PlanProperties({
  detail,
  draft,
  headings,
  activeHeading,
  onSelectHeading,
  displayNameOf,
}: {
  detail: PlanDetail;
  /** The live document is the source for Contents and document facts. */
  draft: string;
  headings: readonly CanvasHeading[];
  activeHeading: string | null;
  onSelectHeading: (address: string) => void;
  displayNameOf: (userId: string | undefined) => string;
}): React.JSX.Element {
  const { plan } = detail;
  const properties = parseFrontmatter(draft);
  // Null unless an agent is working this exact plan on this device.
  const work = usePlanWorkFor(plan.id);

  return (
    <>
      <PlanRailRow label="Status">
        <PlanStatusGlyph status={plan.status} />
        <span className="truncate">{planStatusMeta(plan).label}</span>
      </PlanRailRow>
      <PlanRailRow label="Priority">
        <PlanPriorityGlyph priority={plan.priority} />
        <span className="truncate capitalize">{plan.priority}</span>
      </PlanRailRow>
      <PlanRailRow label="Owner">
        <PlanAuthorMark source="human" />
        <span className="truncate">{displayNameOf(plan.ownerUserId)}</span>
      </PlanRailRow>
      <TimestampRow label="Created" iso={plan.createdAt} />

      <PlanRailSubsection title="Contents">
        <PlanContents
          headings={headings}
          activeAddress={activeHeading}
          onSelect={onSelectHeading}
        />
      </PlanRailSubsection>

      <PlanChecklist className="mt-3.5" subPlans={detail.subPlans} work={work} />

      {properties.length > 0 && (
        <PlanRailSubsection title="Document">
          {properties.map((property) => (
            <PlanRailRow key={property.key} label={property.key}>
              <span className="truncate">{property.value}</span>
            </PlanRailRow>
          ))}
        </PlanRailSubsection>
      )}
    </>
  );
}
