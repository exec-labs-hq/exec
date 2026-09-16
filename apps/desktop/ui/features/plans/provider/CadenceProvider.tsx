import { useCallback, useEffect, useMemo } from "react";
import { reviewReconcile } from "../../reviews/public.js";
import { CadenceContext } from "./CadenceContext.js";
import { usePlanCardDetails } from "../runtime/usePlanCardDetails.js";
import { usePlansIndex } from "../runtime/usePlansIndex.js";
import { useOrganizationMembers } from "../runtime/useOrganizationMembers.js";
import { usePlanWorktreeBindings, useWorktreePlans } from "../runtime/usePlanWorktrees.js";
import type { PlanPriority } from "../model/contracts.js";

export function CadenceProvider({
  children,
  organizationId,
}: {
  children: React.ReactNode;
  organizationId: string | null;
}): React.JSX.Element {
  const plansIndex = usePlansIndex(organizationId);
  const worktreePlans = useWorktreePlans();

  // Answer anything a previous application process left open once, rather than
  // coupling recovery to the plan surface a person happens to open.
  useEffect(() => { void reviewReconcile().catch(() => undefined); }, []);

  const worktreeBindings = usePlanWorktreeBindings(plansIndex.sourcePlans, worktreePlans);
  const cardDetails = usePlanCardDetails(organizationId, worktreeBindings.bindings);
  const membersByUserId = useOrganizationMembers(organizationId);
  const setPlanPriority = useCallback(
    (planId: string, priority: PlanPriority, expectedVersion: number): Promise<void> =>
      plansIndex.setPlanPriority(planId, priority, expectedVersion, cardDetails.updateCardDetail),
    [plansIndex.setPlanPriority, cardDetails.updateCardDetail],
  );

  const value = useMemo(() => ({
    organizationId,
    plans: plansIndex.plans,
    plansStatus: plansIndex.plansStatus,
    plansError: plansIndex.plansError,
    refreshPlans: plansIndex.refreshPlans,
    createPlan: plansIndex.createPlan,
    getPlanDetail: plansIndex.getPlanDetail,
    bindPlanWorktree: worktreeBindings.bindPlanWorktree,
    bindPlanRepository: worktreeBindings.bindPlanRepository,
    getPlanBinding: worktreeBindings.getPlanBinding,
    getPlanByThread: worktreeBindings.getPlanByThread,
    planCardDetail: cardDetails.planCardDetail,
    requestPlanCardDetail: cardDetails.requestPlanCardDetail,
    setPlanPriority,
    membersByUserId,
  }), [
    organizationId, plansIndex.plans, plansIndex.plansStatus, plansIndex.plansError,
    plansIndex.refreshPlans, plansIndex.createPlan, plansIndex.getPlanDetail,
    worktreeBindings.bindPlanWorktree, worktreeBindings.bindPlanRepository,
    worktreeBindings.getPlanBinding, worktreeBindings.getPlanByThread,
    cardDetails.planCardDetail, cardDetails.requestPlanCardDetail, setPlanPriority, membersByUserId,
  ]);
  return <CadenceContext.Provider value={value}>{children}</CadenceContext.Provider>;
}
