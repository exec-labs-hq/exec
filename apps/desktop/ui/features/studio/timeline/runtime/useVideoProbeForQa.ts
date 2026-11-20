import { useEffect } from 'react';
import { installVideoProbeForQa } from '../../runtime/video-performance-probe.js';
import { sharedSpriteCache } from './sprite-cache.js';

/** QA builds only: exposes the budget probe while the dock is mounted. Nothing is installed in a shipped window. */
export function useVideoProbeForQa(): void {
  useEffect(() => installVideoProbeForQa(window, () => sharedSpriteCache.totalBytes), []);
}
