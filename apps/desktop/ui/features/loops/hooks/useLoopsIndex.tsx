/** Shared authoritative Loops index, refreshed from change-event hints. */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { loopList, loopWorkspaceList } from '../api.js';
import type { LoopsContextValue, LoopsStatus } from '../model/runtime.js';
import { on } from '../../../platform/tauri/events.js';

const LoopsContext = createContext<LoopsContextValue | null>(null);

export function LoopsProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [loops, setLoops] = useState<LoopsContextValue['loops']>([]);
  const [workspaces, setWorkspaces] = useState<LoopsContextValue['workspaces']>(new Map());
  const [status, setStatus] = useState<LoopsStatus>('loading');
  // A refresh in flight while another is requested must not resolve out of
  // order and show an older snapshot.
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++generation.current;
    try {
      // Runs waiting on a person are notifications. The index never counts
      // them, so there remains one answer to a number a person sees once.
      const [nextLoops, nextWorkspaces] = await Promise.all([loopList(), loopWorkspaceList()]);
      if (current !== generation.current) return;
      setLoops(nextLoops);
      setWorkspaces(new Map(nextWorkspaces.map((entry) => [entry.threadId, entry])));
      setStatus('ready');
    } catch {
      if (current !== generation.current) return;
      setStatus('error');
    }
  }, []);

  useEffect(() => {
    void refresh();
    const listeners = [
      on('exec://loops-changed', () => void refresh()),
      on('exec://loop-run-changed', () => void refresh()),
    ];
    return () => {
      for (const listener of listeners) void listener.then((off) => off());
    };
  }, [refresh]);

  const value = useMemo(
    () => ({ loops, workspaces, status, refresh }),
    [loops, workspaces, status, refresh],
  );
  return <LoopsContext.Provider value={value}>{children}</LoopsContext.Provider>;
}

export function useLoops(): LoopsContextValue {
  const value = useContext(LoopsContext);
  if (!value) throw new Error('useLoops must be used inside LoopsProvider');
  return value;
}
