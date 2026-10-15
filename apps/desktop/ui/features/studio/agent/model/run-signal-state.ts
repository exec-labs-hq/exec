import type { StudioGenerationEvent, StudioRunActivityEvent } from '../../../../platform/tauri/studio/activity.js';

export interface CallSignal {
  event: StudioRunActivityEvent;
  receipt: number;
  startedAt: number;
  active: boolean;
}
export interface GenerationSignal {
  event: StudioGenerationEvent;
  receipt: number;
  startedAt: number | null;
  active: boolean;
}
export interface SignalState {
  receipt: number;
  calls: Map<string, CallSignal>;
  generations: Map<string, GenerationSignal>;
}

function put<T extends { active: boolean; receipt: number }>(
  map: Map<string, T>, id: string, next: T, limit: number,
): boolean {
  if (!map.has(id) && map.size >= limit) {
    let oldest: string | undefined;
    let receipt = Infinity;
    for (const [key, signal] of map) {
      if (!signal.active && signal.receipt < receipt) {
        oldest = key;
        receipt = signal.receipt;
      }
    }
    if (oldest === undefined) return false;
    map.delete(oldest);
  }
  map.set(id, next);
  return true;
}

export function applyActivity(state: SignalState, event: StudioRunActivityEvent): boolean {
  const prior = state.calls.get(event.callId);
  if (prior && (prior.event.tool !== event.tool || !prior.active || event.state === 'started')) return false;
  if (!prior && event.state === 'finished') return false;
  const receipt = state.receipt + 1;
  const accepted = put(state.calls, event.callId, {
    event: { ...event }, receipt, startedAt: prior?.startedAt ?? receipt,
    active: event.state === 'started',
  }, 64);
  if (accepted) state.receipt = receipt;
  return accepted;
}

export function applyGeneration(state: SignalState, event: StudioGenerationEvent): boolean {
  const prior = state.generations.get(event.generationId);
  if (prior && (!prior.active || prior.event.model !== event.model
    || prior.event.total !== event.total || event.done < prior.event.done)) return false;
  const active = event.state === 'pending' || event.state === 'running';
  const receipt = state.receipt + 1;
  const accepted = put(state.generations, event.generationId, {
    event: { ...event }, receipt, active,
    startedAt: prior?.startedAt ?? (active ? receipt : null),
  }, 8);
  if (accepted) state.receipt = receipt;
  return accepted;
}
