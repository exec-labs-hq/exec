import { createLogger } from '../logging/index.js';

/** True when Vite serves the browser-only preview without a Tauri runtime. */
export const isBrowserPreview =
  import.meta.env?.DEV === true
  && typeof window !== 'undefined'
  && !('__TAURI_INTERNALS__' in window);

/**
 * Fire-and-forget stand-in for a command in browser preview mode.
 *
 * Results that affect UI state still arrive through the preview event bus.
 */
export const mockCommand = (name: string, _args?: unknown): Promise<void> => {
  createLogger('ui-dev').debug('command skipped in browser preview', { command: name });
  return Promise.resolve();
};
