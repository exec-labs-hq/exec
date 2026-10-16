import { useCallback, useEffect, useState } from 'react';
import type { TurnArtifact, TurnArtifactsPort } from '../model/turn-artifacts.js';

/**
 * The artifacts written since a turn began. A failed lookup shows nothing rather than an error:
 * the card is a convenience, and the answer above it is already complete.
 */
export function useTurnArtifacts(
  port: TurnArtifactsPort | null,
  since: number | null,
  artifactIds?: readonly string[],
) {
  const [artifacts, setArtifacts] = useState<readonly TurnArtifact[]>([]);
  const [loads, setLoads] = useState(0);
  const refresh = useCallback(() => setLoads((count) => count + 1), []);
  const idsKey = artifactIds ? artifactIds.join(',') : null;

  useEffect(() => port?.subscribe?.(refresh), [port, refresh]);

  useEffect(() => {
    if (!port || since === null || (artifactIds !== undefined && artifactIds.length === 0)) {
      setArtifacts([]);
      return undefined;
    }
    let cancelled = false;
    const allowed = artifactIds ? new Set(artifactIds) : null;
    port.changedSince(since).then(
      (found) => {
        if (!cancelled) {
          setArtifacts(allowed ? found.filter((item) => allowed.has(item.artifactId)) : found);
        }
      },
      () => { if (!cancelled) setArtifacts([]); },
    );
    return () => { cancelled = true; };
  }, [port, since, loads, idsKey]);

  return { artifacts, refresh };
}
