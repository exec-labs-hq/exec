import { useContext, useEffect, useRef } from 'react';

import { NavigationGuardContext, type LeaveGuard } from './NavigationGuardContext.js';

/** Shell side: ask the active surface whether it may be unmounted. */
export function useConfirmLeave(): () => Promise<boolean> {
  const context = useContext(NavigationGuardContext);
  return context?.confirmLeave ?? (async () => true);
}

/** Surface side: hold the leave gate for the component's mounted lifetime. */
export function useLeaveGuard(guard: LeaveGuard): void {
  const context = useContext(NavigationGuardContext);
  const guardRef = useRef(guard);
  guardRef.current = guard;
  const register = context?.registerLeaveGuard;

  useEffect(() => {
    if (!register) return;
    register(() => guardRef.current());
    return () => register(null);
  }, [register]);
}
