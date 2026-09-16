import { useCallback, useEffect, useState } from "react";
import {
  execBindPlanWorktree,
  execListPlanWorktreeBindings,
  execRecoverPlanWorktreeBindings,
  execScanWorktreePlans,
} from "../api/worktrees.js";
import type { RemotePlan } from "../model/contracts.js";
import type { PlanWorktreeBinding } from "../model/runtime.js";
import type { WorktreePlan } from "../model/projector.js";

export function useWorktreePlans() {
  const [worktreePlans, setWorktreePlans] = useState<WorktreePlan[]>([]);
  useEffect(() => {
    let active = true;
    void execScanWorktreePlans().then((found) => {
      if (active) setWorktreePlans(found);
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  return worktreePlans;
}

export function usePlanWorktreeBindings(plans: RemotePlan[], worktreePlans: WorktreePlan[]) {
  const [bindings, setBindings] = useState<Record<string, PlanWorktreeBinding>>({});
  const bindPlanWorktree = useCallback(async (planId: string, binding: PlanWorktreeBinding) => {
    if (!binding.threadId) throw new Error("A repository thread is required for this binding.");
    await execBindPlanWorktree(planId, binding.threadId, binding.worktreePath);
    setBindings((current) => ({ ...current, [planId]: binding }));
  }, []);
  const bindPlanRepository = useCallback((
    planId: string,
    binding: Omit<PlanWorktreeBinding, "threadId"> & { threadId: null },
  ): void => { setBindings((current) => ({ ...current, [planId]: binding })); }, []);

  useEffect(() => {
    let active = true;
    void execRecoverPlanWorktreeBindings().catch(() => undefined)
      .then(() => execListPlanWorktreeBindings()).then((saved) => {
        if (!active) return;
        const hydrated: Record<string, PlanWorktreeBinding> = {};
        for (const binding of saved) hydrated[binding.planId] = {
          planId: binding.planId, repositoryId: null, worktreePath: binding.worktreePath,
          threadId: binding.threadId, slug: binding.slug ?? "",
        };
        setBindings(hydrated);
      }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  const getPlanBinding = useCallback(
    (planId: string): PlanWorktreeBinding | null => bindings[planId] ?? null, [bindings],
  );
  const getPlanByThread = useCallback((threadId: string) => {
    for (const [planId, binding] of Object.entries(bindings)) {
      if (binding.threadId === threadId) return { planId, binding };
    }
    const checkedOut = worktreePlans.filter((found) => found.threadId === threadId);
    if (checkedOut.length !== 1) return null;
    const found = checkedOut[0]!;
    const plan = found.planId
      ? plans.find((candidate) => candidate.id === found.planId)
      : plans.find((candidate) => candidate.slug === found.slug);
    if (!plan) return null;
    return {
      planId: plan.id,
      binding: {
        planId: plan.id, repositoryId: null, worktreePath: found.worktreePath,
        threadId, slug: found.slug,
      },
    };
  }, [bindings, worktreePlans, plans]);

  return { bindings, bindPlanWorktree, bindPlanRepository, getPlanBinding, getPlanByThread };
}
