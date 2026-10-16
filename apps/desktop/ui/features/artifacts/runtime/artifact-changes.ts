/** Publication changes an artifact's location, including references held by other surfaces. */
const listeners = new Map<string, Set<() => void>>();

export function subscribeArtifactChanges(threadId: string, listener: () => void): () => void {
  const current = listeners.get(threadId) ?? new Set<() => void>();
  current.add(listener);
  listeners.set(threadId, current);
  return () => {
    current.delete(listener);
    if (current.size === 0) listeners.delete(threadId);
  };
}

export function notifyArtifactChange(threadId: string): void {
  listeners.get(threadId)?.forEach(listener => listener());
}
