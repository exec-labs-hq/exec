import { useCanvasPerformanceProbeForQa, useCanvasOpeningPhasesForQa } from './useCanvasPerformanceProbeForQa.js';

declare const __EXEC_CANVAS_PERFORMANCE_QA__: boolean;
const enabled = typeof __EXEC_CANVAS_PERFORMANCE_QA__ !== 'undefined' && __EXEC_CANVAS_PERFORMANCE_QA__;
const disabledProbe = (_paneKey: string) => ({ probe: null, snapshot: null });
const disabledOpeningPhases: typeof useCanvasOpeningPhasesForQa = () => {};

/** Bundle-constant selection removes the private implementation from ordinary builds. */
export const useCanvasPerformanceProbe = enabled ? useCanvasPerformanceProbeForQa : disabledProbe;
export const useCanvasOpeningPhases = enabled ? useCanvasOpeningPhasesForQa : disabledOpeningPhases;
