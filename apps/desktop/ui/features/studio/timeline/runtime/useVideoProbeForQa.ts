import { useEffect } from 'react';
import { installVideoProbeForQa } from '../../runtime/video-performance-probe.js';
import { sharedSpriteCache } from './sprite-cache.js';

declare const __EXEC_CANVAS_PERFORMANCE_QA__: boolean;

type ProbeWindow = Window & { __execVideoProbe?: unknown };

function useVideoProbeForQaEnabled(): void {
  useEffect(() => {
    const qaFlag = typeof __EXEC_CANVAS_PERFORMANCE_QA__ !== 'undefined' && __EXEC_CANVAS_PERFORMANCE_QA__;
    if (!qaFlag && import.meta.env.MODE !== 'qa') return;
    const win = window as ProbeWindow;
    const dispose = installVideoProbeForQa(win, () => sharedSpriteCache.totalBytes);
    const installed = win.__execVideoProbe;
    return () => {
      if (installed !== undefined && win.__execVideoProbe !== installed) {
        const current = win.__execVideoProbe;
        dispose();
        win.__execVideoProbe = current;
        return;
      }
      dispose();
    };
  }, []);
}

function useVideoProbeForQaNoop(): void {}

/** QA builds only: exposes the budget probe while the dock is mounted. Nothing is installed in a shipped window. */
export const useVideoProbeForQa: () => void =
  !import.meta.env.DEV && import.meta.env.MODE !== 'qa'
    && (typeof __EXEC_CANVAS_PERFORMANCE_QA__ === 'undefined' || !__EXEC_CANVAS_PERFORMANCE_QA__)
    ? useVideoProbeForQaNoop
    : useVideoProbeForQaEnabled;
