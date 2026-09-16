/**
 * useCoreEvent - React hook face of the typed platform event listener: one typed core-event
 * subscription tied to a component's lifetime.
 * Why: every window needs "listen on mount, unlisten on unmount", and the
 * async unlisten handshake is easy to leak (especially under StrictMode's
 * dev double-mount). One hook owns that dance so no component repeats it.
 * How it fits: Rust core emits → platform event listener (tauri listen) → this hook →
 * caller's handler → component state/refs.
 */
import { useEffect, useRef } from 'react';
import { on } from '../../platform/tauri/events.js';
import type { EventPayloadMap } from '../../platform/tauri/event-contract.js';

/**
 * Subscribe `handler` to a core event while the component is mounted.
 * The handler lives in a ref, so callers may pass inline closures without
 * tearing down and re-creating the tauri listener on every render — only a
 * change of `event` itself resubscribes.
 */
export function useCoreEvent<E extends keyof EventPayloadMap>(
  event: E,
  handler: (payload: EventPayloadMap[E]) => void,
): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler; // always call the latest closure, never a stale one

  useEffect(() => {
    // The platform listener hands back the unlisten function *asynchronously* (it is a
    // Promise). Plain words: asking tauri to start listening takes a moment;
    // if the component unmounts before that moment finishes, we must remember
    // "we are already dead" and immediately unlisten when the late answer
    // finally arrives — otherwise that listener would live (and fire) forever
    // with no owner. StrictMode's dev double-mount hits exactly this window.
    let unlisten: (() => void) | null = null;
    let dead = false;
    void on(event, (payload) => handlerRef.current(payload)).then((un) => {
      if (dead) un(); // unmounted mid-subscribe: kill the late listener now
      else unlisten = un;
    });
    return () => {
      dead = true;
      unlisten?.();
    };
  }, [event]);
}
