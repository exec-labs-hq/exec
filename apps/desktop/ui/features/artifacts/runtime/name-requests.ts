import { useSyncExternalStore } from 'react';

/**
 * Which artifact tabs are waiting for a name before they can be saved. A save can start anywhere
 * (the chip, the chat card, the close dialog) while the answer is typed in the chip, so the request
 * lives here, outside any one component. The count only ever grows per tab, so asking again re-focuses
 * the title even if the person dismissed the first request.
 */
export function createNameRequests() {
  const counts = new Map<string, number>();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  return {
    /** 0 when the tab is not waiting for a name. */
    get: (tabId: string): number => counts.get(tabId) ?? 0,
    raise(tabId: string): void {
      counts.set(tabId, (counts.get(tabId) ?? 0) + 1);
      notify();
    },
    clear(tabId: string): void {
      if (counts.delete(tabId)) notify();
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const artifactNameRequests = createNameRequests();

export function useNameRequest(tabId: string): number {
  return useSyncExternalStore(artifactNameRequests.subscribe, () => artifactNameRequests.get(tabId));
}
