/** PTT hold timer shared by the focused console cluster and floating overlay. */
import { useEffect, useRef, useState } from 'react';
import { lockHandsfree } from '../../../platform/tauri/voice.js';
import type { SessionState } from '../../../platform/tauri/event-contract.js';

export const LOCK_SHOW_MS = 2_000;
export const LOCK_AT_MS = 15_000;

export interface PttLockState {
  visible: boolean;
  progress: number;
}

/**
 * Measures only a continuous ptt_capture state. `enabled` is controlled by the
 * dock owner so the console and overlay cannot both invoke lock_handsfree.
 */
export function usePttLock(state: SessionState, enabled = true): PttLockState {
  const [view, setView] = useState<PttLockState>({ visible: false, progress: 0 });
  const fired = useRef(false);

  useEffect(() => {
    if (!enabled || state !== 'ptt_capture') {
      fired.current = false;
      setView({ visible: false, progress: 0 });
      return undefined;
    }

    const started = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const held = now - started;
      const visible = held >= LOCK_SHOW_MS;
      const progress = visible
        ? Math.min(1, (held - LOCK_SHOW_MS) / (LOCK_AT_MS - LOCK_SHOW_MS))
        : 0;
      setView({ visible, progress });
      if (held >= LOCK_AT_MS && !fired.current) {
        fired.current = true;
        void lockHandsfree();
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [enabled, state]);

  return view;
}
