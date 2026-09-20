import { useCallback, useState } from "react";

const DISMISSED_PLAN_WORK_STRIPS_KEY = "exec:dismissed_plan_strips";

/**
 * Keeps a person's local strip dismissals across refreshes without affecting
 * Host-session liveness. The strip's context still comes from the plan runtime.
 */
export function usePlanWorkStrip() {
  const [dismissedPlanWorkStripIds, setDismissedPlanWorkStripIds] = useState<Set<string>>(() => {
    try {
      const raw = window.localStorage.getItem(DISMISSED_PLAN_WORK_STRIPS_KEY);
      return raw ? new Set(JSON.parse(raw)) : new Set();
    } catch {
      return new Set();
    }
  });

  const dismissPlanWorkStrip = useCallback((planId: string): void => {
    setDismissedPlanWorkStripIds((previous) => {
      const next = new Set(previous);
      next.add(planId);
      try {
        window.localStorage.setItem(DISMISSED_PLAN_WORK_STRIPS_KEY, JSON.stringify([...next]));
      } catch {
        // Ignore storage quota errors: the current session remains dismissed.
      }
      return next;
    });
  }, []);

  const isPlanWorkStripDismissed = useCallback(
    (planId: string): boolean => dismissedPlanWorkStripIds.has(planId),
    [dismissedPlanWorkStripIds],
  );

  return { dismissPlanWorkStrip, isPlanWorkStripDismissed };
}
