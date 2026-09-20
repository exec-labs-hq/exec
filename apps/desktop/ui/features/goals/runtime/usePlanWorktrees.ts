import { useCallback, useState } from "react";
import type { PlanWorktreeBinding } from "../model/runtime.js";

/**
 * Keeps the existing Plan editor pointed at the repository workspace selected
 * for this Console session. Durable execution ownership belongs to Goal and
 * Run, so Plan-to-worktree associations must not be written to local storage.
 */
export function usePlanWorktreeBindings() {
  const [bindings, setBindings] = useState<Record<string, PlanWorktreeBinding>>({});
  const bindPlanRepository = useCallback((
    planId: string,
    binding: Omit<PlanWorktreeBinding, "threadId"> & { threadId: null },
  ): void => { setBindings((current) => ({ ...current, [planId]: binding })); }, []);

  const getPlanBinding = useCallback(
    (planId: string): PlanWorktreeBinding | null => bindings[planId] ?? null, [bindings],
  );
  const getPlanByThread = useCallback((threadId: string) => {
    for (const [planId, binding] of Object.entries(bindings)) {
      if (binding.threadId === threadId) return { planId, binding };
    }
    return null;
  }, [bindings]);

  return { bindings, bindPlanRepository, getPlanBinding, getPlanByThread };
}
