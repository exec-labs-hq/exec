import type {
  EventPayloadMap,
  MemoryApiStatus,
  MemoryHit,
  MemoryStatsPayload,
} from '../../../platform/tauri/event-contract.js';

export type { EventPayloadMap, MemoryApiStatus, MemoryHit, MemoryStatsPayload };

export type FilterKey = 'all' | MemoryHit['kind'];

export const FILTERS: ReadonlyArray<readonly [FilterKey, string]> = [
  ['all', 'All'],
  ['standing_context', 'Standing'],
  ['episode', 'Episodes'],
  ['fact', 'Facts'],
  ['trace', 'Trace'],
];

export const EMPTY_STATS: MemoryStatsPayload['stats'] = {
  nodeCount: 0,
  edgeCount: 0,
  walBytes: 0,
  snapshotBytes: 0,
  codeIndexWorkspaces: 0,
  queryCacheEntries: 0,
  queryCacheHits: 0,
  queryCacheMisses: 0,
};
