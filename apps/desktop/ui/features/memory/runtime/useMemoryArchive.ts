import { useCallback, useState } from 'react';
import { archiveMemory, restoreMemory } from '../api/client.js';
import type { MemoryRecord } from '../model/types.js';

export interface UseMemoryArchiveOptions {
  memoryId?: string;
  onChanged?: (memory: MemoryRecord) => void;
}

export function useMemoryArchive({ memoryId, onChanged }: UseMemoryArchiveOptions) {
  const [busyAction, setBusyAction] = useState<'archive' | 'restore' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async (targetId: string, action: 'archive' | 'restore') => {
    try {
      setBusyAction(action);
      setError(null);
      const memory = action === 'archive'
        ? await archiveMemory(targetId)
        : await restoreMemory(targetId);
      onChanged?.(memory);
      return memory;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : `Unable to ${action} memory`;
      setError(message);
      return null;
    } finally {
      setBusyAction(null);
    }
  }, [onChanged]);

  return {
    archive: (targetId = memoryId) => targetId ? run(targetId, 'archive') : Promise.resolve(null),
    restore: (targetId = memoryId) => targetId ? run(targetId, 'restore') : Promise.resolve(null),
    busyAction,
    error,
  };
}
