export interface TimelineAudioTarget {
  readonly seq: number;
  readonly projectId: string;
  readonly kind: 'music' | 'voice';
  readonly trackId?: string;
  readonly trackName?: string;
  readonly startFrame: number;
  /** Text to start the composer with, for example a template's music brief. */
  readonly prompt?: string;
}

const MAX_PENDING_PROJECTS = 16;
let nextSeq = 0;
const latestByProject = new Map<string, TimelineAudioTarget>();
const listenersByProject = new Map<string, Set<(target: TimelineAudioTarget | null) => void>>();

export function requestTimelineAudioTarget(
  input: Omit<TimelineAudioTarget, 'seq'>,
): TimelineAudioTarget {
  nextSeq += 1;
  const target: TimelineAudioTarget = { ...input, seq: nextSeq };
  if (latestByProject.has(input.projectId)) {
    latestByProject.delete(input.projectId);
  } else if (latestByProject.size >= MAX_PENDING_PROJECTS) {
    const oldest = latestByProject.keys().next().value;
    if (oldest !== undefined) latestByProject.delete(oldest);
  }
  latestByProject.set(input.projectId, target);
  const listeners = listenersByProject.get(input.projectId);
  if (listeners) {
    for (const fn of [...listeners]) fn(target);
  }
  return target;
}

export function peekTimelineAudioTarget(projectId: string): TimelineAudioTarget | null {
  return latestByProject.get(projectId) ?? null;
}

export function clearTimelineAudioTarget(projectId: string): void {
  if (!latestByProject.delete(projectId)) return;
  const listeners = listenersByProject.get(projectId);
  if (listeners) {
    for (const fn of [...listeners]) fn(null);
  }
}

export function subscribeTimelineAudioTarget(
  projectId: string,
  listener: (target: TimelineAudioTarget | null) => void,
): () => void {
  if (!projectId) return () => {};
  let set = listenersByProject.get(projectId);
  if (!set) {
    set = new Set();
    listenersByProject.set(projectId, set);
  }
  set.add(listener);
  return () => {
    const cur = listenersByProject.get(projectId);
    if (!cur) return;
    cur.delete(listener);
    if (cur.size === 0) listenersByProject.delete(projectId);
  };
}
