import { createContext, useContext } from 'react';

import type { PlanWorkContext } from '../../model/projector.js';

const ActivePlanWork = createContext<PlanWorkContext | null>(null);

export function ActivePlanWorkProvider({ value, children }: { value: PlanWorkContext | null; children: React.ReactNode }): React.JSX.Element {
  return <ActivePlanWork.Provider value={value}>{children}</ActivePlanWork.Provider>;
}

export function usePlanWorkFor(planId: string): PlanWorkContext | null {
  const value = useContext(ActivePlanWork);
  return value?.planId === planId ? value : null;
}
