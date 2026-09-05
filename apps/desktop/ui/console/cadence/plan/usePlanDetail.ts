/**
 * The plan's cloud-side record: metadata, comment threads, AI review runs.
 *
 * Document text is not here. `.exec/plans/<slug>/plan.md` is the plan; this is
 * the org-scoped index that says the plan exists and who is involved.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { PlanDetail } from "../../../shared/plan-types.js";
import { useCadence } from "../CadenceProvider.js";
import { errorMessage } from "./plan-status.js";

export interface PlanDetailState {
  detail: PlanDetail | null;
  setDetail: (next: PlanDetail) => void;
  /** Set when the plan's record could not be loaded. The file is separate. */
  loadError: string | null;
  reload: () => Promise<void>;
}

export function usePlanDetail(planId: string): PlanDetailState {
  const { getPlanDetail } = useCadence();
  const [detail, setDetail] = useState<PlanDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // The plan this hook is currently answering for. A response that arrives for
  // a plan we have moved on from is discarded rather than shown, so a slow load
  // can never repopulate the surface with the wrong plan.
  const requestedRef = useRef(planId);
  requestedRef.current = planId;

  const reload = useCallback(async () => {
    setLoadError(null);
    try {
      const next = await getPlanDetail(planId);
      if (requestedRef.current !== planId) return;
      setDetail(next);
    } catch (error) {
      if (requestedRef.current !== planId) return;
      setLoadError(errorMessage(error, "Couldn't load this plan."));
    }
  }, [getPlanDetail, planId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { detail, setDetail, loadError, reload };
}
