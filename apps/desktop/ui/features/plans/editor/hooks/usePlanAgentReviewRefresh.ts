import { useEffect } from 'react';

import { onReviewChanged } from '../../../reviews/public.js';
import type { PlanDetail } from '../../model/contracts.js';

/** Refreshes this plan's durable state when the native review coordinator reports a change. */
export function usePlanAgentReviewRefresh({
  detail,
  isOwner,
  reload,
}: {
  detail: PlanDetail | null;
  isOwner: boolean;
  reload: () => Promise<void>;
}): void {
  useEffect(() => {
    if (!detail || !isOwner) return;
    const planId = detail.plan.id;
    let cancelled = false;
    const unlisten = onReviewChanged((change) => {
      if (cancelled || change.scope !== 'plan' || change.scopeId !== planId) return;
      void reload().catch(() => undefined);
    });
    return () => {
      cancelled = true;
      void unlisten.then((stop) => stop()).catch(() => undefined);
    };
  }, [detail?.plan.id, isOwner, reload]);
}
