import { useEffect, useRef } from 'react';
import { on } from '../../../platform/tauri/events.js';

/** Invalidate disk-backed lists only after a Canvas title or draft location is durable. */
export function useSavedCanvasRefresh(
  ownsThread: string | ((threadId: string) => boolean) | undefined,
  enabled: boolean,
  refresh: () => void,
) {
  const current = useRef({ ownsThread, refresh });
  current.current = { ownsThread, refresh };
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const registration = on('studio://catalog-changed', ({ threadId }) => {
      if (!live) return;
      const { ownsThread: owns, refresh: invalidate } = current.current;
      if (typeof owns === 'function' ? owns(threadId) : owns === threadId) invalidate();
    });
    return () => {
      live = false;
      void registration.then((stop) => stop(), () => undefined);
    };
  }, [enabled]);
}
