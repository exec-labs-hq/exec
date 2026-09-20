import { useCallback, useEffect, useRef, useState } from 'react';

import { errorMessage } from '../../../platform/tauri/operations.js';
import type { PlanDetail } from '../model/contracts.js';
import { useCadence } from '../provider/CadenceContext.js';

export interface PlanDetailState {
  detail: PlanDetail | null;
  setDetail: (next: PlanDetail) => void;
  loadError: string | null;
  reload: () => Promise<void>;
}

export function useArchivedPlanDetail(planId: string): PlanDetailState {
  const { getPlanDetail } = useCadence();
  const [detail, setDetail] = useState<PlanDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const requestedRef = useRef(planId);
  requestedRef.current = planId;
  const reload = useCallback(async (): Promise<void> => {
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
  useEffect(() => { void reload(); }, [reload]);
  return { detail, setDetail, loadError, reload };
}
