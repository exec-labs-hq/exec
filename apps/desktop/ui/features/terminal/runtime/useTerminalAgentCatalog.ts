import { useSyncExternalStore } from 'react';

import {
  getTerminalAgentCatalog,
  onTerminalAgentsChanged,
  refreshTerminalAgents,
  type TerminalAgentCatalogItem,
} from '../../../platform/tauri/terminal/catalog.js';

export type TerminalAgentCatalogStatus = 'loading' | 'loaded';

export interface TerminalAgentCatalogSnapshot {
  items: TerminalAgentCatalogItem[];
  status: TerminalAgentCatalogStatus;
  revision: number;
}

const EMPTY: TerminalAgentCatalogSnapshot = { items: [], status: 'loading', revision: -1 };
let snapshot: TerminalAgentCatalogSnapshot = EMPTY;
let reading = false;
let versionsRequested = false;
let unlisten: (() => void) | null = null;
const listeners = new Set<() => void>();

function publish(next: TerminalAgentCatalogSnapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

async function read(): Promise<void> {
  if (reading) return;
  reading = true;
  try {
    const catalog = await getTerminalAgentCatalog();
    publish({ items: catalog.items, status: 'loaded', revision: catalog.revision });
  } catch {
    // A failed refresh never clears a usable catalog. An initial failure is an
    // honest loaded empty state, not a reason to turn a native scan into polling.
    publish({ items: snapshot.items, status: 'loaded', revision: snapshot.revision });
  } finally {
    reading = false;
  }
}

/** Re-reads immediately after a local terminal-agent mutation. */
export function revalidateTerminalAgents(): void {
  void read();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (unlisten === null) {
    unlisten = () => {};
    void onTerminalAgentsChanged(() => { void read(); }).then((dispose) => { unlisten = dispose; });
  }
  void read();
  if (!versionsRequested) {
    versionsRequested = true;
    void refreshTerminalAgents().catch(() => {
      // Version labels are best-effort and never block the catalog.
    });
  }
  return () => { listeners.delete(listener); };
}

/** Reads the shared terminal-agent catalog, including unavailable agents. */
export function useTerminalAgentCatalog(): TerminalAgentCatalogSnapshot {
  return useSyncExternalStore(subscribe, () => snapshot, () => snapshot);
}

/** Returns the current launchable agents in native catalog order. */
export function launchableTerminalAgents(
  items: TerminalAgentCatalogItem[],
): TerminalAgentCatalogItem[] {
  return items
    .filter((item) => item.readiness === 'ready' && item.enabled)
    .sort((left, right) => left.order - right.order);
}
