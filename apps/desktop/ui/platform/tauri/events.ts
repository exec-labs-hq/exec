import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { devOn } from './dev-bus.js';
import type { EventPayloadMap } from './event-contract.js';
import { isBrowserPreview } from './runtime.js';

/**
 * Subscribe to a core event with the payload type inferred from the name.
 * Returns Tauri's unlisten function so callers can clean up their lifecycle.
 */
export function on<E extends keyof EventPayloadMap>(
  event: E,
  handler: (payload: EventPayloadMap[E]) => void,
): Promise<UnlistenFn> {
  if (isBrowserPreview) return Promise.resolve(devOn(event, handler));
  return listen<EventPayloadMap[E]>(event, (next) => handler(next.payload));
}
