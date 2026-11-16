import { useEffect, useState } from 'react';
import { companionCorner, onCompanionCorner, type CompanionCorner } from '../../../platform/tauri/companion.js';

/** Listen before reading so a late initial answer cannot undo a newer native move. */
export function useCompanionCorner(): CompanionCorner | null {
  const [corner, setCorner] = useState<CompanionCorner | null>(null);
  useEffect(() => {
    let active = true;
    let heard = false;
    let stop: (() => void) | undefined;
    void (async () => {
      const unlisten = await onCompanionCorner((next) => {
        if (!active) return;
        heard = true;
        setCorner(next);
      });
      if (!active) { unlisten(); return; }
      stop = unlisten;
      const initial = await companionCorner();
      if (active && !heard) setCorner(initial);
    })().catch(() => { if (active && !heard) setCorner('bottom-right'); });
    return () => { active = false; stop?.(); };
  }, []);
  return corner;
}
