import { useEffect, useState } from 'react';
import { on } from '../../../../platform/tauri/events.js';

const DERIVED_RECIPES = new Set(['sprite-v1', 'peaks-v1', 'poster-v1']);

/** Bumps whenever a thumbnail, waveform or poster finishes for this project, so dependants redraw. */
export function useDerivedRevision(projectId: string): number {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let alive = true, stop: (() => void) | undefined;
    void on('studio://derived', (ev) => {
      if (alive && ev.projectId === projectId && (ev.state === 'ready' || ev.state === 'failed') && DERIVED_RECIPES.has(ev.recipe)) {
        setRevision((v) => v + 1);
      }
    }).then((fn) => (alive ? (stop = fn) : fn()), () => {});
    return () => { alive = false; stop?.(); };
  }, [projectId]);
  return revision;
}
