import { useCallback, useState } from 'react';
import { archiveMemory, restoreMemory } from '../api/client.js';
import { memoryErrorMessage } from '../model/draft.js';
import { useMemoryWriteIntent } from './useMemoryWriteIntent.js';
import type { MemoryRecord, NoteReadRef } from '../model/types.js';

export interface UseMemoryArchiveOptions {
  memoryId?: string;
  readRef?: NoteReadRef | null;
  onChanged?: (memory: MemoryRecord) => void;
  onError?: (cause: unknown) => void;
}

export function useMemoryArchive({ memoryId, readRef, onChanged, onError }: UseMemoryArchiveOptions) {
  const operationId = useMemoryWriteIntent();
  const [busyAction, setBusyAction] = useState<'archive' | 'restore' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async (targetId: string, action: 'archive' | 'restore', reference?: NoteReadRef | null) => {
    try {
      setBusyAction(action);
      setError(null);
      const id = reference ? operationId({ targetId, action, reference }) : undefined;
      const mutate = action === 'archive' ? archiveMemory : restoreMemory;
      const memory = reference ? await mutate(targetId, reference, id) : await mutate(targetId);
      onChanged?.(memory);
      return memory;
    } catch (cause) {
      const message = memoryErrorMessage(cause, `Unable to ${action} memory`);
      setError(message);
      onError?.(cause);
      return null;
    } finally {
      setBusyAction(null);
    }
  }, [onChanged, onError, operationId]);

  return {
    archive: (targetId = memoryId, reference = readRef) => targetId ? run(targetId, 'archive', reference) : Promise.resolve(null),
    restore: (targetId = memoryId, reference = readRef) => targetId ? run(targetId, 'restore', reference) : Promise.resolve(null),
    busyAction,
    error,
    clearError: () => setError(null),
  };
}
