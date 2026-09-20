import { useEffect, useRef } from 'react';
import type { RemotePlan } from '../../model/contracts.js';

/** Requests detail only for rows approaching the viewport. */
export function usePlanListRowHydration(
  plan: RemotePlan,
  requestPlanCardDetail: (plan: RemotePlan) => void,
): React.RefObject<HTMLDivElement | null> {
  const node = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const element = node.current;
    if (!element) return;
    if (typeof IntersectionObserver !== 'function') {
      requestPlanCardDetail(plan);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) requestPlanCardDetail(plan);
      },
      { rootMargin: '200px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [plan, requestPlanCardDetail]);

  return node;
}
