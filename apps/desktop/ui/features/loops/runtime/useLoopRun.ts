import { useCallback, useEffect, useRef, useState } from 'react';
import { on } from '../../../platform/tauri/events.js';
import { onSshHostsChanged } from '../../../platform/tauri/hosts.js';
import { loopRunGet } from '../api/run-page.js';
import type { LoopRunSnapshot } from '../model/run-page.js';

/** Events invalidate an owner-scoped snapshot; polling repairs a missed event. */
export function useLoopRun(loopId: string, runId: string | null) {
  const [snapshot, setSnapshot] = useState<LoopRunSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const inFlight = useRef<{ key: string; promise: Promise<LoopRunSnapshot | null> } | null>(null);
  const refresh = useCallback(async (): Promise<LoopRunSnapshot | null> => {
    if (!runId) return null;
    const key = `${loopId}:${runId}`;
    if (inFlight.current?.key === key) return inFlight.current.promise;
    const epoch = ++generation.current;
    const promise = (async () => {
      try {
        const value = await loopRunGet(loopId, runId);
        if (generation.current !== epoch) return null;
        setSnapshot(value); setError(null); setLoading(false);
        return value;
      } catch {
        if (generation.current === epoch) {
          setError("Couldn't load this Run. Try again."); setLoading(false);
        }
        return null;
      }
    })();
    inFlight.current = { key, promise };
    try { return await promise; } finally {
      if (inFlight.current?.promise === promise) inFlight.current = null;
    }
  }, [loopId, runId]);

  useEffect(() => {
    setSnapshot(null); setError(null); setLoading(Boolean(runId));
    if (!runId) return;
    void refresh();
    const offRun = on('exec://loop-run-changed', (event) => {
      if (event.runId === runId) void refresh();
    });
    const offHosts = onSshHostsChanged(() => void refresh());
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => {
      ++generation.current;
      inFlight.current = null;
      window.clearInterval(timer);
      void offRun.then((unlisten) => unlisten()).catch(() => undefined);
      void offHosts.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, [refresh, runId]);

  return { snapshot: snapshot?.loop.id === loopId && snapshot.run.id === runId ? snapshot : null, loading, error, refresh };
}
