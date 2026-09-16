/** Final public boundary for Console navigation guard consumers. */
export { NavigationGuardProvider } from './NavigationGuardProvider.js';
export { GUARD_TIMEOUT_MS } from './model/leave-guard.js';
export { useConfirmLeave, useLeaveGuard } from '../../../components/navigation-guard/public.js';
export type { LeaveDecision, LeaveGuard } from '../../../components/navigation-guard/public.js';
