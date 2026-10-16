import { useCallback, useEffect, useState } from 'react';
import type { TerminalArtifact, TerminalArtifactsPort } from '../model/artifacts.js';

const slotStartSeconds = new Map<string, number>();

function sinceForSlot(threadId: string, slotId: string): number {
  const key = `${threadId}:${slotId}`;
  const existing = slotStartSeconds.get(key);
  if (existing !== undefined) return existing;
  const now = Math.floor(Date.now() / 1000);
  slotStartSeconds.set(key, now);
  return now;
}

export function resetTerminalArtifactsSlot(threadId: string, slotId: string): void {
  slotStartSeconds.set(`${threadId}:${slotId}`, Math.floor(Date.now() / 1000));
}

/**
 * Tracks artifacts written in the terminal agent's worktree since this terminal slot started,
 * refreshing live whenever the CLI agent writes, patches, or publishes an artifact.
 */
export function useTerminalArtifacts(
  port: TerminalArtifactsPort | null | undefined,
  enabled: boolean,
  threadId: string,
  slotId: string,
) {
  const [artifacts, setArtifacts] = useState<readonly TerminalArtifact[]>([]);
  const [loads, setLoads] = useState(0);
  const refresh = useCallback(() => setLoads((count) => count + 1), []);

  useEffect(() => {
    if (!enabled || !port?.subscribe) return undefined;
    return port.subscribe(refresh);
  }, [enabled, port, refresh]);

  useEffect(() => {
    if (!enabled || !port) {
      setArtifacts([]);
      return undefined;
    }
    let cancelled = false;
    const since = sinceForSlot(threadId, slotId);
    port.changedSince(since).then(
      (found) => {
        if (!cancelled) setArtifacts(found);
      },
      () => {
        if (!cancelled) setArtifacts([]);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [enabled, port, threadId, slotId, loads]);

  return { artifacts, refresh };
}
