import type { CanvasAgentPhase } from './contracts.js';
import type { CallSignal, SignalState } from './run-signal-state.js';
import type { StudioRunActivityEvent } from '../../../../platform/tauri/studio/activity.js';

export interface CanvasSignalFlags { blocked: boolean; settling: boolean; waiting: boolean }
export interface CanvasSignalSnapshot {
  phase: CanvasAgentPhase;
  generation: { done: number; total: number; model: string } | null;
}

function toolPhase(event: StudioRunActivityEvent): CanvasAgentPhase {
  if (
    event.tool === 'canvas_generate_image'
    || event.tool === 'video_generate_audio'
    || event.tool === 'video_generate'
    || event.tool === 'video_media_transcribe'
    || event.tool === 'canvas_generation_status'
  ) return 'generating';
  return event.effect === 'read' ? 'reading' : 'designing';
}

export function signalSnapshot(state: SignalState, flags: CanvasSignalFlags): CanvasSignalSnapshot {
  let latestActive: CallSignal | undefined;
  let latestFinished: CallSignal | undefined;
  let latestStart = 0;
  for (const call of state.calls.values()) {
    latestStart = Math.max(latestStart, call.startedAt);
    if (call.active && (!latestActive || call.startedAt > latestActive.startedAt)) latestActive = call;
    if (!call.active && (!latestFinished || call.receipt > latestFinished.receipt)) latestFinished = call;
  }
  let generation: CanvasSignalSnapshot['generation'] = null;
  let generationStart = 0;
  let placed = false;
  for (const signal of state.generations.values()) {
    if (signal.active && (signal.startedAt ?? 0) > generationStart) {
      const { done, total, model } = signal.event;
      generation = { done, total, model };
      generationStart = signal.startedAt ?? 0;
    }
    if (signal.event.state === 'done' && signal.startedAt !== null
      && signal.startedAt > latestStart && signal.receipt > latestStart) placed = true;
  }
  const phase: CanvasAgentPhase = flags.blocked ? 'blocked'
    : flags.settling ? 'settling' : flags.waiting ? 'waiting'
    : latestActive ? toolPhase(latestActive.event)
    : placed ? 'placing' : latestFinished ? toolPhase(latestFinished.event) : 'starting';
  return { phase, generation };
}
