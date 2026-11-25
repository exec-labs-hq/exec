import { useCallback, useEffect, useRef, useState } from 'react';

import { showErrorToast } from '../../../components/toast.js';
import { getWorktreeCleanup, setWorktreeCleanup, type WorktreeCleanupDays } from '../../../platform/tauri/worktree-cleanup.js';

type CleanupState =
  | { kind: 'loading' | 'unavailable' }
  | { kind: 'ready' | 'saving'; days: WorktreeCleanupDays };

export function useWorktreeCleanup() {
  const [state, setState] = useState<CleanupState>({ kind: 'loading' });
  const request = useRef(0);

  const load = useCallback(async (): Promise<void> => {
    const current = ++request.current;
    setState({ kind: 'loading' });
    try {
      const days = await getWorktreeCleanup();
      if (request.current === current) setState({ kind: 'ready', days });
    } catch {
      if (request.current !== current) return;
      setState({ kind: 'unavailable' });
      showErrorToast('Could not load worktree cleanup. Try again.', 'worktree-cleanup:load');
    }
  }, []);

  useEffect(() => {
    void load();
    return () => { request.current += 1; };
  }, [load]);

  const save = async (days: WorktreeCleanupDays): Promise<void> => {
    if (state.kind !== 'ready' || days === state.days) return;
    const current = ++request.current;
    setState({ kind: 'saving', days: state.days });
    try {
      const confirmedDays = await setWorktreeCleanup(days);
      if (request.current === current) setState({ kind: 'ready', days: confirmedDays });
    } catch {
      if (request.current !== current) return;
      showErrorToast('Could not confirm the worktree cleanup change. Try again.', 'worktree-cleanup:save');
      await load();
    }
  };

  return { state, load, save };
}
