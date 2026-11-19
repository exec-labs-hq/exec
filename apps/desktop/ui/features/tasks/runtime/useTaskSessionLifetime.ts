import { useCallback, useEffect, useRef } from 'react';
import type { TaskSessionPorts, TaskSessionTicket } from './task-session-ports.js';

/** An accepted native operation may finish; only its current UI lifetime may continue. */
export function useTaskSessionLifetime({ userId, navigationKey, captureNavigation }: TaskSessionPorts) {
  const mounted = useRef(true);
  const scope = useRef({ userId, navigationKey });
  const account = useRef({ userId });
  if (account.current.userId !== userId) account.current = { userId };
  if (scope.current.userId !== userId || scope.current.navigationKey !== navigationKey) {
    scope.current = { userId, navigationKey };
  }
  const renderedScope = scope.current;
  const renderedAccount = account.current;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  return useCallback((background = false): TaskSessionTicket => {
    const intent = background ? null : captureNavigation();
    const current = () => mounted.current && account.current === renderedAccount
      && (background || (scope.current === renderedScope && intent?.current() === true));
    return {
      current,
      assertCurrent: () => {
        if (!current()) {
          const error = new Error('This chat is no longer open. Your draft was kept.');
          error.name = 'cancelled';
          throw error;
        }
      },
    };
  }, [captureNavigation, renderedScope, renderedAccount]);
}
