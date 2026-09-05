/**
 * One place a surface can say "not yet" to a navigation.
 *
 * A surface holding unsaved work cannot defend itself, because the actions that
 * unmount it - Back, Forward, the sidebar, a settings jump, a core-driven route
 * change - all live in the shell. Without a shared gate each of those is a
 * separate way to lose someone's typing, and the surface would have to be
 * rediscovered by every new caller.
 *
 * The contract is deliberately narrow:
 *
 * - At most one guard is registered at a time. Two surfaces holding unsaved
 *   work at once is not a state this window can be in.
 * - A guard says why it refused, not merely that it did, because "your text is
 *   not saved" and "the agent could not be stopped" call for different offers.
 * - **An unknown outcome is not permission.** A guard that throws or outlives
 *   its bound has not saved anything, so the shell must not treat it as if it
 *   had. It fails closed.
 *
 * Failing closed alone would be its own bug: a surface that can never settle
 * would trap the person in the window. So a blocked navigation is not the end
 * of the conversation - it asks, in plain words, whether to leave anyway.
 *
 * The one exception is a surface that could not prove it stopped what it
 * started. Discarding cannot settle that, so leaving is not offered for it: the
 * person is pointed at the action that can, which the surface keeps on screen.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

/**
 * Why a surface will or will not be unmounted.
 *
 * - `allow`: everything the surface owns is settled.
 * - `unsaved`: work exists only in the surface, so leaving discards it. That is
 *   a decision a person is allowed to make.
 * - `termination_unknown`: something the surface started could not be proven
 *   stopped. Leaving does not settle it, so it is not offered as a choice.
 */
export type LeaveDecision = 'allow' | 'unsaved' | 'termination_unknown';

/** Resolves `allow` when the surface is willing to be unmounted. */
export type LeaveGuard = () => Promise<LeaveDecision>;

/**
 * Upper bound on how long the shell waits for a surface to settle. Long enough
 * for a slow disk write, short enough that nobody thinks the window is stuck.
 */
export const GUARD_TIMEOUT_MS = 6000;

/**
 * Why the guard refused, which decides what the person is asked. `unknown` is
 * the shell's own verdict on a guard that threw or outlived its bound.
 */
type BlockReason = Exclude<LeaveDecision, 'allow'> | 'unknown';

/** `leave` is null where leaving settles nothing, so it is not offered at all. */
const PROMPT: Record<BlockReason, { title: string; body: string; leave: string | null }> = {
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

interface NavigationGuardValue {
  registerLeaveGuard: (guard: LeaveGuard | null) => void;
  confirmLeave: () => Promise<boolean>;
}

const NavigationGuardContext = createContext<NavigationGuardValue | null>(null);

export function NavigationGuardProvider({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  const guardRef = useRef<LeaveGuard | null>(null);
  // The question on screen, and the answer the waiting navigation needs.
  const [prompt, setPrompt] = useState<BlockReason | null>(null);
  const decideRef = useRef<((leave: boolean) => void) | null>(null);

  const registerLeaveGuard = useCallback((guard: LeaveGuard | null) => {
    guardRef.current = guard;
  }, []);

  const ask = useCallback(
    (reason: BlockReason) =>
      new Promise<boolean>((resolve) => {
        // Only one question at a time; a second would stack dialogs over a
        // decision the person is already making.
        decideRef.current?.(false);
        decideRef.current = resolve;
        setPrompt(reason);
      }),
    [],
  );

  const decide = useCallback((leave: boolean) => {
    const resolve = decideRef.current;
    decideRef.current = null;
    setPrompt(null);
    resolve?.(leave);
  }, []);

  const confirmLeave = useCallback(async (): Promise<boolean> => {
    const guard = guardRef.current;
    if (!guard) return true;

    let timeoutId = 0;
    const TIMED_OUT = Symbol('timed-out');
    let outcome: LeaveDecision | typeof TIMED_OUT;
    try {
      outcome = await Promise.race([
        guard(),
        new Promise<typeof TIMED_OUT>((resolve) => {
          timeoutId = window.setTimeout(() => resolve(TIMED_OUT), GUARD_TIMEOUT_MS);
        }),
      ]);
    } catch {
      // A guard that threw did not save anything. Treating that as consent
      // would discard work on the strength of a bug.
      outcome = TIMED_OUT;
    } finally {
      window.clearTimeout(timeoutId);
    }

    if (outcome === 'allow') return true;
    // The guard's own reason is carried through unchanged; only the shell's
    // inability to get an answer becomes 'unknown'.
    return ask(outcome === TIMED_OUT ? 'unknown' : outcome);
  }, [ask]);

  const value = useMemo(
    () => ({ registerLeaveGuard, confirmLeave }),
    [confirmLeave, registerLeaveGuard],
  );
  return (
    <NavigationGuardContext.Provider value={value}>
      {children}
      {prompt ? <LeavePrompt reason={prompt} onDecide={decide} /> : null}
    </NavigationGuardContext.Provider>
  );
}

function LeavePrompt({
  reason,
  onDecide,
}: {
  reason: BlockReason;
  onDecide: (leave: boolean) => void;
}): React.JSX.Element {
  const copy = PROMPT[reason];
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      role="dialog"
      aria-modal="true"
      aria-label={copy.title}
    >
      <div className="absolute inset-0 bg-black/40" onClick={() => onDecide(false)} />
      <div className="relative w-[380px] rounded-card border border-border bg-card shadow-floating">
        <div className="px-5 pt-5">
          <p className="text-[13px] font-medium leading-snug text-foreground">{copy.title}</p>
          <p className="pt-1.5 text-[12px] leading-5 text-muted-foreground">{copy.body}</p>
        </div>
        <div className="flex items-center justify-end gap-2 px-5 pb-5 pt-4">
          {/* Staying is the safe answer, so it is the one that reads as default. */}
          <button
            type="button"
            autoFocus
            onClick={() => onDecide(false)}
            className="rounded-sm border border-border px-2.5 py-1 text-[12px] text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
          >
            {copy.leave ? 'Stay' : 'Got it'}
          </button>
          {copy.leave && (
            <button
              type="button"
              onClick={() => onDecide(true)}
              className="rounded-sm px-2.5 py-1 text-[12px] text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
            >
              {copy.leave}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Shell side: ask the active surface whether it may be unmounted. */
export function useConfirmLeave(): () => Promise<boolean> {
  const context = useContext(NavigationGuardContext);
  return context?.confirmLeave ?? (async () => true);
}

/**
 * Surface side: hold the gate for as long as this component is mounted.
 * The guard is read through a ref, so a surface may pass a fresh closure on
 * every render without re-registering.
 */
export function useLeaveGuard(guard: LeaveGuard): void {
  const context = useContext(NavigationGuardContext);
  const guardRef = useRef(guard);
  guardRef.current = guard;
  const register = context?.registerLeaveGuard;

  useEffect(() => {
    if (!register) return;
    register(() => guardRef.current());
    // Release on unmount so a departed surface cannot block the next navigation.
    return () => register(null);
  }, [register]);
}
