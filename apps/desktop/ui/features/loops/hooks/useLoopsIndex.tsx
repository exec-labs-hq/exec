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

import { goalScheduleList } from '../api.js';
import type { LoopsContextValue, LoopsStatus } from '../model/runtime.js';
import { on } from '../../../platform/tauri/events.js';

const LoopsContext = createContext<LoopsContextValue | null>(null);

export function LoopsProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [loops, setLoops] = useState<LoopsContextValue['loops']>([]);
  const [status, setStatus] = useState<LoopsStatus>('loading');
  // A refresh in flight while another is requested must not resolve out of
  // order and show an older snapshot.
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++generation.current;
    try {
      const nextLoops = await goalScheduleList();
      if (current !== generation.current) return;
      setLoops(nextLoops);
      setStatus('ready');
    } catch {
      if (current !== generation.current) return;
      setStatus('error');
    }
  }, []);

  useEffect(() => {
    void refresh();
    const listeners = [
      on('exec://goal-schedules-changed', () => void refresh()),
      on('exec://goal-run-changed', () => void refresh()),
    ];
    return () => {
      for (const listener of listeners) void listener.then((off) => off());
    };
  }, [refresh]);

  const value = useMemo(
    () => ({ loops, status, refresh }),
    [loops, status, refresh],
  );
  return <LoopsContext.Provider value={value}>{children}</LoopsContext.Provider>;
}

export function useLoops(): LoopsContextValue {
  const value = useContext(LoopsContext);
  if (!value) throw new Error('useLoops must be used inside LoopsProvider');
  return value;
}
