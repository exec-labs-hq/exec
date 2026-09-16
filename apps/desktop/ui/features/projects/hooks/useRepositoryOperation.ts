import { useCallback, useRef, useState } from 'react';

import {
  cancelOperation as cancelNativeOperation,
  waitForOperation,
} from '../../../platform/tauri/projects/operations.js';
import type { OperationSnapshot } from '../../../platform/tauri/operations.js';

export interface RepositoryOperationController {
  operation: OperationSnapshot | null;
  runOperation: <Result>(accepted: OperationSnapshot<Result>) => Promise<Result>;
  cancelOperation: (operationId: string) => Promise<void>;
  cancelCurrentOperation: () => Promise<void>;
}

/** Tracks one accepted native project operation through its terminal result. */
export function useRepositoryOperation(): RepositoryOperationController {
  const [operation, setOperation] = useState<OperationSnapshot | null>(null);
  const currentOperationRef = useRef<OperationSnapshot | null>(null);

  const runOperation = useCallback(async <Result,>(
    accepted: OperationSnapshot<Result>,
  ): Promise<Result> => {
    currentOperationRef.current = accepted;
    setOperation(accepted);
    try {
      return await waitForOperation(accepted, (progress) => {
        if (currentOperationRef.current?.id !== accepted.id) return;
        currentOperationRef.current = progress;
        setOperation(progress);
      });
    } finally {
      if (currentOperationRef.current?.id === accepted.id) {
        currentOperationRef.current = null;
        setOperation(null);
      }
    }
  }, []);

  const cancelOperation = useCallback(async (operationId: string): Promise<void> => {
    const accepted = currentOperationRef.current;
    if (!accepted || accepted.id !== operationId) return;
    await cancelNativeOperation(accepted.id);
  }, []);

  const cancelCurrentOperation = useCallback(async (): Promise<void> => {
    const accepted = currentOperationRef.current;
    if (accepted) await cancelNativeOperation(accepted.id);
  }, []);

  return { operation, runOperation, cancelOperation, cancelCurrentOperation };
}
