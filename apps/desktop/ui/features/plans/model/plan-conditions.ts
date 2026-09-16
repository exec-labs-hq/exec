import type { OpenCondition } from "../../notifications/public.js";
import type { RemotePlan } from "./contracts.js";

/** The producer id. Must match the kinds' prefix enforced by the native registry. */
export const PLANS_SOURCE = "plans";

/**
 * Every plan condition open right now.
 *
 * Call this only with an index that actually loaded. An empty array means
 * nothing is open, while producing it from a failed request would clear alerts.
 */
export function planConditions(plans: RemotePlan[]): OpenCondition[] {
  const conditions: OpenCondition[] = [];
  for (const plan of plans) {
    if (plan.status === "blocked") {
      conditions.push(condition(plan, "plans.blocked"));
      continue;
    }
    if (plan.status === "review") {
      conditions.push(condition(plan, "plans.review_waiting"));
    }
  }
  return conditions;
}

function condition(plan: RemotePlan, kind: string): OpenCondition {
  return {
    kind,
    subjectKind: "plan",
    subjectId: plan.id,
    groupKey: `plan:${plan.id}`,
    projectId: null,
    reasonCode: null,
    params: { label: plan.title, planId: plan.id },
    occurredAtMs: Date.parse(plan.updatedAt) || Date.now(),
  };
}
