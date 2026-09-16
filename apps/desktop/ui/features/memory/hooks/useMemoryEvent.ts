import { useEffect, useRef } from 'react';

import { on } from '../../../platform/tauri/events.js';
import type { EventPayloadMap } from '../model/contracts.js';

/** Typed native event subscription with cleanup for a listener that resolves late. */
export function useMemoryEvent<E extends keyof EventPayloadMap>(
  event: E,
  handler: (payload: EventPayloadMap[E]) => void,
): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void on(event, (payload) => handlerRef.current(payload)).then((unsubscribe) => {
      if (disposed) unsubscribe();
      else unlisten = unsubscribe;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [event]);
}
