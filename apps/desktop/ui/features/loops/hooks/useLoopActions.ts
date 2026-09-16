import { useCallback, useState } from 'react';

import { loopRunLocation } from '../api.js';
import type { LoopRun } from '../model/contracts.js';

export interface LoopActions {
  busy: boolean;
  error: string | null;
  notice: string | null;
  run: (work: () => Promise<void>, success?: string) => Promise<void>;
  openRun: (run: LoopRun) => Promise<void>;
  showNotice: (notice: string) => void;
  dismiss: () => void;
}

/** Shared action state for a Loop detail without owning the route or its draft. */
export function useLoopActions({
  refresh,
  onOpenThread,
}: {
  refresh: () => Promise<void>;
  onOpenThread: (threadId: string) => void;
}): LoopActions {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const run = useCallback(async (work: () => Promise<void>, success?: string) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await refresh();
      if (success) setNotice(success);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }, [refresh]);

  const openRun = useCallback(async (run: LoopRun) => {
    try {
      const location = await loopRunLocation(run.id);
      if (location.threadId) {
        onOpenThread(location.threadId);
        return;
      }
      setError('This Run has no workspace on this computer yet. Its report is still available.');
    } catch (failure) {
      setError(errorText(failure));
    }
  }, [onOpenThread]);

  const dismiss = useCallback(() => {
    setNotice(null);
    setError(null);
  }, []);

  const showNotice = useCallback((next: string) => setNotice(next), []);

  return { busy, error, notice, run, openRun, showNotice, dismiss };
}

function errorText(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return 'That could not be completed. Try again.';
}
