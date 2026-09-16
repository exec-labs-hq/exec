import { createContext } from 'react';

/** Reasons an active surface may allow or refuse being unmounted. */
export type LeaveDecision = 'allow' | 'unsaved' | 'termination_unknown';

/** Resolves `allow` when the active surface is safe to unmount. */
export type LeaveGuard = () => Promise<LeaveDecision>;

export interface NavigationGuardValue {
  registerLeaveGuard: (guard: LeaveGuard | null) => void;
  confirmLeave: () => Promise<boolean>;
}

export const NavigationGuardContext = createContext<NavigationGuardValue | null>(null);
