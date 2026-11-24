import { useEffect, useMemo, useState } from 'react';
import { on } from '../../../platform/tauri/events.js';
import { loopGet } from '../api/runs.js';

export interface RunNeighbours {
  loading: boolean;
  /** The Run just before this one, or null at the oldest known Run. */
  older: string | null;
  /** The Run just after this one, or null at the newest. */
  newer: string | null;
}

const NONE: RunNeighbours = { loading: false, older: null, newer: null };
const LOADING: RunNeighbours = { ...NONE, loading: true };

/**
 * Finds the Runs on either side of this one in the Loop's newest page of history.
 * A Run beyond that page, or a failed read, simply has no neighbours: stepping is a
 * convenience, so it never shows an error or blocks the page.
 */
export function useRunNeighbours(loopId: string, runId: string): RunNeighbours {
  const selection = useMemo(() => ({ loopId, runId }), [loopId, runId]);
  const [neighbours, setNeighbours] = useState<{ selection: typeof selection; value: RunNeighbours } | null>(null);
  useEffect(() => {
    let cancelled = false;
    let reading = false;
    let queued = false;
    const read = async (): Promise<void> => {
      if (cancelled) return;
      if (reading) { queued = true; return; }
      reading = true;
      setNeighbours({ selection, value: LOADING });
      let value = NONE;
      try {
        const { runs } = await loopGet(selection.loopId);
        const index = runs.items.findIndex((run) => run.id === selection.runId);
        if (index >= 0) {
          value = { ...NONE, newer: runs.items[index - 1]?.id ?? null, older: runs.items[index + 1]?.id ?? null };
        }
      } catch {
        // The history read must never block the Run page.
      } finally {
        reading = false;
      }
      if (cancelled) return;
      if (queued) { queued = false; void read(); }
      else setNeighbours({ selection, value });
    };
    void read();
    const off = on('exec://loops-changed', () => void read()).catch(() => undefined);
    return () => {
      cancelled = true;
      void off.then((unlisten) => unlisten?.()).catch(() => undefined);
    };
  }, [selection]);
  // Even an A -> B -> A navigation must wait for the new read of A.
  return neighbours?.selection === selection ? neighbours.value : LOADING;
}
