/**
 * The Terminal agent catalog, shared process-wide.
 *
 * Feature: `planning/features/2026-09-07-chat-and-terminal-agents.md`.
 *
 * This is deliberately simpler than `harness-inventory.ts`, and the difference
 * is worth stating. That module retries, because the Harness Host is a separate
 * process that may not be up when a webview mounts, so an empty answer there is
 * genuinely ambiguous. This catalog is answered by the desktop process itself
 * from a filesystem scan. An empty answer is a real answer, and retrying it
 * would only add latency and a spinner nobody needs.
 *
 * What it does own:
 *
 * - **Cache.** One read serves every surface, so opening the `+` menu after
 *   Settings does not re-scan.
 * - **Invalidation by revision.** Native emits a revision when the catalog
 *   changes. Anything that mutates an agent therefore updates every surface
 *   without each of them knowing about the others.
 * - **Background version refresh.** Requested once per session, off the path of
 *   any interaction. Versions arriving late change the catalog revision, which
 *   repaints whatever is mounted.
 */
import { useSyncExternalStore } from 'react';

import {
  getTerminalAgentCatalog,
  onTerminalAgentsChanged,
  refreshTerminalAgents,
  type TerminalAgentCatalogItem,
} from '../shared/ipc.js';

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
    // A failed read never clears a good answer: unknown is not empty. On the
    // very first read there is nothing to keep, and `loaded` with no items is
    // the honest state, which the menu renders as "no ready terminal agents".
    publish({ items: snapshot.items, status: 'loaded', revision: snapshot.revision });
  } finally {
    reading = false;
  }
}

/** Re-read now. Called on mount and after any local mutation. */
export function revalidateTerminalAgents(): void {
  void read();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  if (unlisten === null) {
    // Assigned before the promise settles so a second subscriber in the same
    // tick cannot register a duplicate listener.
    unlisten = () => {};
    void onTerminalAgentsChanged(() => {
      void read();
    }).then((dispose) => {
      unlisten = dispose;
    });
  }

  void read();

  if (!versionsRequested) {
    versionsRequested = true;
    // Version probes are the only part of detection that spawns anything. They
    // are requested once, in the background, and their results arrive through
    // the change event rather than by making anyone wait.
    void refreshTerminalAgents().catch(() => {
      // A refresh that never happens costs a version label, nothing more.
    });
  }

  return () => {
    listeners.delete(listener);
  };
}

/** The whole catalog, including agents that are not ready. Settings uses this. */
export function useTerminalAgentCatalog(): TerminalAgentCatalogSnapshot {
  return useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => snapshot,
  );
}

/**
 * Only the agents a person can start right now, in catalog order.
 *
 * The workspace menu shows exactly this. An unavailable or disabled agent is
 * never offered as launchable, so the menu cannot lead to a failure that was
 * predictable before the click.
 */
export function launchableTerminalAgents(
  items: TerminalAgentCatalogItem[],
): TerminalAgentCatalogItem[] {
  return items
    .filter((item) => item.readiness === 'ready' && item.enabled)
    .sort((left, right) => left.order - right.order);
}
