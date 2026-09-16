import { invokeAcceptedCommand } from './acceptance.js';

/** Ask execm to search memory. Results arrive as a `memory:result` event. */
export const memorySearch = (query: string, kind?: string): Promise<void> =>
  invokeAcceptedCommand('memory_search', { query, kind });

export const memoryGet = (id: string): Promise<void> =>
  invokeAcceptedCommand('memory_get', { id });

export const memoryList = (
  filters?: Record<string, unknown>,
  limit?: number,
  cursor?: string,
): Promise<void> => invokeAcceptedCommand('memory_list', { filters, limit, cursor });

export const memoryCreate = (
  node: Record<string, unknown>,
  edges?: Record<string, unknown>[],
): Promise<void> => invokeAcceptedCommand('memory_create', { node, edges });

export const memoryUpdate = (id: string, patch: Record<string, unknown>): Promise<void> =>
  invokeAcceptedCommand('memory_update', { id, patch });

export const memoryDelete = (id: string): Promise<void> =>
  invokeAcceptedCommand('memory_delete', { id });

export const memoryPin = (id: string, pinned: boolean): Promise<void> =>
  invokeAcceptedCommand('memory_pin', { id, pinned });

/** Forget one memory node by id. A `memory:changed` event follows on success. */
export const memoryForget = (id: string): Promise<void> =>
  invokeAcceptedCommand('memory_forget', { id });

/** Request execm resource stats. Results arrive as a `memory:stats` event. */
export const memoryGetStats = (): Promise<void> => invokeAcceptedCommand('memory_get_stats');
