/** Shared presentation helpers for real (cloud-backed) cadence plans. */
import { StatusDot, type StatusDotVariant } from "@astryxdesign/core/StatusDot";
import type { PlanStatus, SubPlanStatus } from "../../shared/plan-types.js";

export type PlanDisplayStatus = Exclude<PlanStatus, "backlog" | "planning"> | "draft";

/** Collapse compatible wire states into the four statuses shown in Exec. */
export function planDisplayStatus(status: PlanStatus): PlanDisplayStatus {
  return status === "backlog" || status === "planning" ? "in_progress" : status;
}

/**
 * Which lane a plan belongs to, for every surface that groups plans.
 *
 * Draft is not a stored status - it is the absence of a confirmed revision - so
 * it has to be derived. Deriving it in each view is how the Board came to show a
 * plan under Draft while the List sorted the same plan as in progress. One rule,
 * one place, both surfaces.
 */
export interface PlanLike {
  status: PlanStatus;
  confirmedPlanRevisionId?: string;
}

export function planLaneStatus(plan: PlanLike): PlanDisplayStatus {
  return plan.confirmedPlanRevisionId ? planDisplayStatus(plan.status) : "draft";
}

/**
 * The dot and words one lane is shown with.
 *
 * It takes a plan rather than a status because `draft` is derived from the
 * absence of a confirmed revision. Passing the stored status alone is what let a
 * draft describe itself as "In progress" in the list while the board filed it
 * under Draft - the same plan, two answers, one of them untrue.
 */
export function planStatusMeta(plan: PlanLike): {
  variant: StatusDotVariant;
  label: string;
} {
  switch (planLaneStatus(plan)) {
    case "draft":
      return { variant: "neutral", label: "Draft" };
    case "done":
      return { variant: "success", label: "Done" };
    case "in_progress":
      return { variant: "accent", label: "In progress" };
    case "review":
      return { variant: "warning", label: "In review" };
    case "blocked":
      return { variant: "error", label: "Blocked" };
    default:
      return { variant: "neutral", label: "In progress" };
  }
}

export function subPlanTone(status: SubPlanStatus): string {
  switch (status) {
    case "done":
      return "text-success";
    case "in_progress":
      return "text-primary";
    case "blocked":
      return "text-danger";
    default:
      return "text-muted-foreground";
  }
}

/** A small status dot + label, used in plan headers and rows. */
export function PlanStatusPill({ plan }: { plan: PlanLike }): React.JSX.Element {
  const meta = planStatusMeta(plan);
  return (
    <span className="inline-flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
      <StatusDot variant={meta.variant} label={`${meta.label} status`} />
      {meta.label}
    </span>
  );
}

/** Compact relative age from an ISO timestamp (e.g. "3h", "2d"). */
export function relativeAgeIso(iso: string): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const minutes = Math.max(1, Math.round((Date.now() - then) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}
