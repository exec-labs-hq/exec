/**
 * Public barrel export for Exec Local Agent Memory Layer feature.
 */

export { MemoryRouteScreen } from './screens/MemoryRouteScreen.js';
export type { MemoryRouteScreenProps } from './screens/MemoryRouteScreen.js';

export { MemoryPage } from './screens/MemoryPage.js';
export type { MemoryPageProps } from './screens/MemoryPage.js';

export {
  isMemoryRoute,
  memoryRouteForDetail,
  memoryRouteForTab,
  parseMemorySubRoute,
} from './model/routes.js';
export type { MemoryTab, ParsedMemoryRoute } from './model/routes.js';

export * from './model/types.js';
export * from './model/settings.js';
export * from './model/processing.js';

export { getMemorySettings, updateMemorySettings } from './api/client.js';

export { useMemoryOverview } from './runtime/useMemoryOverview.js';
export { useMemorySearch } from './runtime/useMemorySearch.js';
export { useMemoryList } from './runtime/useMemoryList.js';
export { useMemoryArchive } from './runtime/useMemoryArchive.js';
export { useCandidateReview } from './runtime/useCandidateReview.js';
export { useTrajectoryList } from './runtime/useTrajectoryList.js';
export { useSources } from './runtime/useSources.js';
export { useProcessing } from './runtime/useProcessing.js';
export { MemoryListSkeleton, MemoryDetailSkeleton } from './components/MemoryListSkeleton.js';
export type { MemoryListSkeletonProps } from './components/MemoryListSkeleton.js';
