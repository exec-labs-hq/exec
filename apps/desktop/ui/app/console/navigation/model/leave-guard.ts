/** Reasons an active surface may allow or refuse being unmounted. */
export type LeaveDecision = 'allow' | 'unsaved' | 'termination_unknown';

/** Resolves `allow` when the active surface is safe to unmount. */
export type LeaveGuard = () => Promise<LeaveDecision>;

/** Upper bound for a surface to settle before the person is asked. */
export const GUARD_TIMEOUT_MS = 6000;

export type LeaveBlockReason = Exclude<LeaveDecision, 'allow'> | 'unknown';

export const LEAVE_PROMPT_COPY: Record<
  LeaveBlockReason,
  { title: string; body: string; leave: string | null }
> = {
  unsaved: {
    title: 'Leave without saving?',
    body: "Your changes to this plan haven't been saved. If you leave now, they will be lost.",
    leave: 'Leave without saving',
  },
  unknown: {
    title: 'Leave without saving?',
    body: "Exec couldn't confirm your changes were saved. If you leave now, they may be lost.",
    leave: 'Leave without saving',
  },
  termination_unknown: {
    title: 'This plan is still busy',
    body: "Exec couldn't confirm the agent stopped, so this plan can't be left yet. Stop it from the plan, then try again.",
    leave: null,
  },
};
