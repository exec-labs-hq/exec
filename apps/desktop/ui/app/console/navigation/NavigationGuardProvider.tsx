import { useCallback, useMemo, useRef, useState } from 'react';

import {
  NavigationGuardContext,
  type LeaveDecision,
  type LeaveGuard,
} from '../../../components/navigation-guard/public.js';
import { LeavePrompt } from './components/LeavePrompt.js';
import {
  GUARD_TIMEOUT_MS,
  type LeaveBlockReason,
} from './model/leave-guard.js';

/** Holds the active leave guard and mediates its asynchronous decision. */
export function NavigationGuardProvider({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  const guardRef = useRef<LeaveGuard | null>(null);
  const [prompt, setPrompt] = useState<LeaveBlockReason | null>(null);
  const decideRef = useRef<((leave: boolean) => void) | null>(null);

  const registerLeaveGuard = useCallback((guard: LeaveGuard | null) => {
    guardRef.current = guard;
  }, []);

  const ask = useCallback(
    (reason: LeaveBlockReason) =>
      new Promise<boolean>((resolve) => {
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
      outcome = TIMED_OUT;
    } finally {
      window.clearTimeout(timeoutId);
    }

    if (outcome === 'allow') return true;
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
