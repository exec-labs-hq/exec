import type { StudioGenerationEvent, StudioRunActivityEvent } from '../../../../platform/tauri/studio/activity.js';
import { applyActivity, applyGeneration, type SignalState } from './run-signal-state.js';
import { signalSnapshot, type CanvasSignalFlags, type CanvasSignalSnapshot } from './run-signal-phase.js';
import { isGeneration, isRunActivity } from './run-signal-validation.js';

export type { CanvasSignalFlags, CanvasSignalSnapshot } from './run-signal-phase.js';
export interface CanvasRunSignals {
  activity(event: StudioRunActivityEvent): boolean;
  generation(event: StudioGenerationEvent): boolean;
  snapshot(flags: CanvasSignalFlags): CanvasSignalSnapshot;
  clear(): void;
}

export function createCanvasRunSignals(projectId: string, runId: string): CanvasRunSignals {
  const state: SignalState = { receipt: 0, calls: new Map(), generations: new Map() };
  let retired = false;
  const current = (event: { projectId: string; runId?: string }) =>
    !retired && event.projectId === projectId && event.runId === runId
    && state.receipt < Number.MAX_SAFE_INTEGER;
  return {
    activity: event => isRunActivity(event) && current(event) && applyActivity(state, event),
    generation: event => isGeneration(event) && current(event) && applyGeneration(state, event),
    snapshot: flags => signalSnapshot(state, flags),
    clear: () => { retired = true; state.calls.clear(); state.generations.clear(); },
  };
}
