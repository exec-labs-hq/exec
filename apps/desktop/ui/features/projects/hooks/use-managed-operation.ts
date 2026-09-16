import { useCallback, useEffect, useRef, useState } from 'react';
import { on } from '../../../platform/tauri/events.js';
import { cancelOperation, getOperation } from '../../../platform/tauri/projects/operations.js';
import { EVENTS } from '../../../platform/tauri/event-contract.js';
import {
  isOperationActive,
  operationErrorMessage,
  type OperationSnapshot,
} from '../../../platform/tauri/operations.js';

export interface ManagedOperation<T> {
  snapshot: OperationSnapshot<T> | null;
  startError: string | null;
  isActive: boolean;
  start: (starter: () => Promise<OperationSnapshot<T>>) => Promise<void>;
  cancel: () => Promise<void>;
  reset: () => void;
}

/** Own one foreground operation. Events are subscribed before callers can
 * start; a get_operation reconciliation closes the acceptance/event race. */
export function useManagedOperation<T>(
  onTerminal?: (snapshot: OperationSnapshot<T>) => void,
): ManagedOperation<T> {
  const [snapshot, setSnapshot] = useState<OperationSnapshot<T> | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const operationId = useRef<string | null>(null);
  const deliveredTerminalId = useRef<string | null>(null);
  const terminalCallback = useRef(onTerminal);
  terminalCallback.current = onTerminal;

  useEffect(() => {
    let mounted = true;
    const apply = (next: OperationSnapshot): void => {
      if (!mounted || next.id !== operationId.current) return;
      const typed = next as OperationSnapshot<T>;
      setSnapshot(typed);
      if (
        ['succeeded', 'failed', 'cancelled', 'timed_out'].includes(typed.state) &&
        deliveredTerminalId.current !== typed.id
      ) {
        deliveredTerminalId.current = typed.id;
        terminalCallback.current?.(typed);
      }
    };
    const subscriptions = Promise.all([
      on(EVENTS.operationProgress, apply),
      on(EVENTS.operationTerminal, apply),
    ]);
    return () => {
      mounted = false;
      void subscriptions.then((unlisten) => unlisten.forEach((stop) => stop()));
    };
  }, []);

  const start = useCallback(async (starter: () => Promise<OperationSnapshot<T>>): Promise<void> => {
    setStartError(null);
    try {
      const accepted = await starter();
      operationId.current = accepted.id;
      deliveredTerminalId.current = null;
      setSnapshot(accepted);
      const current = await getOperation<T>(accepted.id);
      if (current) {
        setSnapshot(current);
        if (
          ['succeeded', 'failed', 'cancelled', 'timed_out'].includes(current.state) &&
          deliveredTerminalId.current !== current.id
        ) {
          deliveredTerminalId.current = current.id;
          terminalCallback.current?.(current);
        }
      } else if (accepted.state === 'succeeded' && deliveredTerminalId.current !== accepted.id) {
        // Browser harness operations complete synchronously and are not retained.
        deliveredTerminalId.current = accepted.id;
        terminalCallback.current?.(accepted);
      }
    } catch (reason) {
      setStartError(operationErrorMessage(reason));
    }
  }, []);

  const cancel = useCallback(async (): Promise<void> => {
    const id = operationId.current;
    if (!id) return;
    try {
      setSnapshot((current) => current ? { ...current, state: 'cancelling', phase: 'cancelling', message: 'Stopping…' } : current);
      const next = await cancelOperation(id);
      setSnapshot(next as OperationSnapshot<T>);
    } catch (reason) {
      setStartError(operationErrorMessage(reason));
    }
  }, []);

  const reset = useCallback(() => {
    operationId.current = null;
    deliveredTerminalId.current = null;
    setSnapshot(null);
    setStartError(null);
  }, []);

  return { snapshot, startError, isActive: isOperationActive(snapshot), start, cancel, reset };
}
