import { useCallback, useRef, useState } from 'react';

/** Runs one person-triggered action at a time and keeps its busy and failure state. */
export function useActionRunner() {
  const busy = useRef(false);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** Resolves true when the action succeeded; false when it failed or another one was running. */
  const run = useCallback(async (id: string, operation: () => Promise<unknown>, failure: string): Promise<boolean> => {
    if (busy.current) return false;
    busy.current = true;
    setPendingId(id);
    setError(null);
    try {
      await operation();
      return true;
    } catch {
      setError(failure);
      return false;
    } finally {
      busy.current = false;
      setPendingId(null);
    }
  }, []);

  const clearError = useCallback(() => setError(null), []);
  return { pendingId, error, run, clearError };
}
