import type { UnlistenFn } from '@tauri-apps/api/event';
import { EVENTS } from '../event-contract.js';
import { errorMessage, type OperationSnapshot } from '../operations.js';
import { invokeFinite } from '../client.js';
import { on } from '../events.js';
import { isBrowserPreview } from '../runtime.js';

export const cancelOperation = (operationId: string): Promise<OperationSnapshot> =>
  isBrowserPreview
    ? Promise.resolve({
      id: operationId,
      kind: 'clone_repository',
      state: 'cancelled',
      phase: 'cancelled',
      message: 'Cancelled.',
      startedAtMs: Date.now(),
      lastProgressAtMs: Date.now(),
    })
    : invokeFinite('cancel_operation', { operation_id: operationId });

export const getOperation = <T>(operationId: string): Promise<OperationSnapshot<T> | null> =>
  isBrowserPreview ? Promise.resolve(null) : invokeFinite('get_operation', { operation_id: operationId });

/** Track a managed native operation through its terminal snapshot. */
export async function waitForOperation<T>(
  accepted: OperationSnapshot<T>,
  onProgress?: (snapshot: OperationSnapshot<T>) => void,
): Promise<T> {
  if (accepted.state === 'succeeded' && accepted.result !== undefined) return accepted.result;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let stops: UnlistenFn[] = [];
    const watchdog = window.setTimeout(() => finish(undefined, new Error('Exec stopped responding while tracking this operation.')), 31 * 60 * 1_000);
    const finish = (value?: T, error?: Error): void => {
      if (settled) return;
      settled = true;
      window.clearTimeout(watchdog);
      stops.forEach((stop) => stop());
      if (error) reject(error); else resolve(value as T);
    };
    const apply = (snapshot: OperationSnapshot): void => {
      if (snapshot.id !== accepted.id || settled) return;
      const typed = snapshot as OperationSnapshot<T>;
      onProgress?.(typed);
      if (typed.state === 'succeeded' && typed.result !== undefined) finish(typed.result);
      else if (['failed', 'cancelled', 'timed_out'].includes(typed.state)) {
        const error = new Error(
          errorMessage(typed.terminalError, "Couldn't complete this operation. Try again."),
        );
        error.name = typed.state;
        finish(undefined, error);
      }
    };
    void Promise.all([
      on(EVENTS.operationProgress, apply),
      on(EVENTS.operationTerminal, apply),
    ]).then((unlisten) => {
      stops = unlisten;
      void getOperation<T>(accepted.id).then(
        (current) => current && apply(current),
        (reason) => finish(undefined, new Error(errorMessage(reason))),
      );
    }, (reason) => finish(undefined, new Error(errorMessage(reason))));
  });
}
