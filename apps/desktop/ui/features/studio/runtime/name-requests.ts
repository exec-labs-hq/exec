import type { NameIssue } from './canvas-name.js';

export interface NameRequest {
  issue: NameIssue;
  /** Distinguishes a repeated request for the same issue, so the title field refocuses every time. */
  nonce: number;
}

/** Per-tab "this canvas needs a name" requests, raised by any save path and shown by that canvas's title. */
export function createNameRequests() {
  const requests = new Map<string, NameRequest>();
  const listeners = new Set<() => void>();
  let nonce = 0;
  const notify = () => { for (const listener of [...listeners]) listener(); };
  return {
    get: (tabId: string): NameRequest | null => requests.get(tabId) ?? null,
    raise(tabId: string, issue: NameIssue) {
      requests.set(tabId, { issue, nonce: ++nonce });
      notify();
    },
    clear(tabId: string) {
      if (requests.delete(tabId)) notify();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
export type NameRequests = ReturnType<typeof createNameRequests>;
