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
  /** The terminal view of each Managed chat agent, listed apart so only agent selectors offer it. */
  managed: TerminalAgentCatalogItem[];
  status: TerminalAgentCatalogStatus;
  revision: number;
}

const EMPTY: TerminalAgentCatalogSnapshot = { items: [], managed: [], status: 'loading', revision: -1 };
let snapshot: TerminalAgentCatalogSnapshot = EMPTY;
let reading = false;
let rereadRequested = false;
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
    publish({ items: catalog.items, managed: catalog.managedTerminals ?? [], status: 'loaded', revision: catalog.revision });
  } catch {
    // A failed refresh never clears a usable catalog. An initial failure is an
    // honest loaded empty state, not a reason to turn a native scan into polling.
    publish({ ...snapshot, status: 'loaded' });
  } finally {
    reading = false;
    if (rereadRequested) {
      rereadRequested = false;
      void read();
    }
  }
}

/** Re-reads immediately after a local terminal-agent mutation. */
export function revalidateTerminalAgents(): void {
  if (reading) {
    rereadRequested = true;
    return;
  }
  void read();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (unlisten === null) {
    unlisten = () => {};
    void onTerminalAgentsChanged(revalidateTerminalAgents).then((dispose) => { unlisten = dispose; });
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

/**
 * What an agent selector offers as Terminal: each Managed agent's terminal view first, then the
 * terminal-only agents. Other launch menus keep using `launchableTerminalAgents` on `items`.
 */
export function launchableSelectorTerminals(
  { items, managed }: Pick<TerminalAgentCatalogSnapshot, 'items' | 'managed'>,
): TerminalAgentCatalogItem[] {
  return [...launchableTerminalAgents(managed), ...launchableTerminalAgents(items)];
}
