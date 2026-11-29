/**
 * The agents a prompt surface may offer: ready, enabled, and shared
 * process-wide.
 *
 * Every surface used to read the inventory itself, once, on mount, and treat a
 * failure as "no agents". That is why the composer kept telling people who have
 * an agent to connect one: the Harness Host is a process, it is not always up
 * the instant a webview mounts, and one unanswered request became a permanent
 * empty list for the rest of the renderer's life.
 *
 * So this owns three things, in one place:
 *
 * - Retry. A host that has not answered yet is asked again, with bounded
 *   backoff and a bounded budget. An empty answer is retried too: at startup
 *   the host can answer before it has finished probing, and "ready" arrives a
 *   moment later.
 * - Cache. The last good answer paints immediately on the next mount, so
 *   switching tabs cannot flash "Connect an agent" at someone who has agents.
 * - Revalidation. Every mount re-reads, from a fresh budget and without waiting
 *   out a backoff already in progress, so a surface that opens the moment the
 *   host comes up sees it come up. Returning to the window re-reads too, so an
 *   agent installed or uninstalled while Exec was in the background appears or
 *   disappears without a restart.
 *
 * A failed read never clears a good answer. Unknown is not empty.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { AvailableHarness as HarnessInventoryItem } from '../../entities/harness/model/inventory.js';
import { getHarnessInventory } from '../../platform/tauri/harness/catalog.js';
import { isRemoteHostId } from '../../platform/tauri/hosts.js';

/**
 * `loading` - no answer worth showing yet.
 * `ready` - at least one agent is available.
 * `unavailable` - the host settled, and there is nothing to offer.
 */
export type HarnessInventoryStatus = 'loading' | 'ready' | 'unavailable';

export interface ReadyHarnesses {
  items: HarnessInventoryItem[];
  status: HarnessInventoryStatus;
}

/**
 * Backoff between attempts, and by its length the budget: four reads over about
 * four seconds. Bounded, because a prompt surface must never sit in a retry
 * loop against a host that is genuinely down.
 */
export const HARNESS_INVENTORY_RETRY_DELAYS_MS = [400, 1_000, 2_500];

const NOTHING_YET: ReadyHarnesses = { items: [], status: 'loading' };
const UNAVAILABLE: ReadyHarnesses = { items: [], status: 'unavailable' };
const subscribeToNothing = () => () => {};
const getNothingYet = () => NOTHING_YET;
const getLocalSnapshot = () => snapshot;

let snapshot: ReadyHarnesses = NOTHING_YET;
let reading = false;
let generation = 0;
let attempt = 0;
let retryTimer: Parameters<typeof clearTimeout>[0] | null = null;
const listeners = new Set<() => void>();

function publish(next: ReadyHarnesses): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

function cancelRetry(): void {
  if (retryTimer === null) return;
  clearTimeout(retryTimer);
  retryTimer = null;
}

/** One read. `null` means the host did not answer, which is not an answer. */
async function readOnce(hostId?: string): Promise<HarnessInventoryItem[] | null> {
  try {
    const result = hostId ? await getHarnessInventory(undefined, hostId) : await getHarnessInventory();
    // An agent must be both installed and enabled by its owner. A ready but
    // disabled agent is "Installed, disabled" in settings and stays hidden.
    return result.items.filter((item) => item.readiness === 'ready' && item.enabled === true);
  } catch {
    return null;
  }
}

async function read(): Promise<void> {
  if (reading) return;
  reading = true;
  try {
    while (listeners.size > 0) {
      const seenGeneration = generation;
      const items = await readOnce();
      if (seenGeneration !== generation) continue;
      if (items && items.length > 0) {
        attempt = 0;
        publish({ items, status: 'ready' });
        return;
      }

      const delay = HARNESS_INVENTORY_RETRY_DELAYS_MS[attempt];
      if (delay !== undefined && listeners.size > 0) {
        attempt += 1;
        retryTimer = setTimeout(() => {
          retryTimer = null;
          void read();
        }, delay);
        // Still trying. A cached list keeps painting; nothing else is claimed.
        if (snapshot.items.length === 0) publish(NOTHING_YET);
        return;
      }

      // Budget spent. A settled empty answer is real and replaces the cache; an
      // unanswered one leaves whatever was last known standing.
      if (items) publish({ items: [], status: 'unavailable' });
      else publish({ items: snapshot.items, status: snapshot.items.length > 0 ? 'ready' : 'unavailable' });
      return;
    }
  } finally {
    reading = false;
  }
}

/**
 * Re-read now, from a fresh budget, cancelling any backoff in progress.
 *
 * Called on every mount: a surface opening right after the host came up must
 * not have to wait out a retry schedule that was set while it was down.
 */
export function revalidateReadyHarnesses(): void {
  generation += 1;
  cancelRetry();
  attempt = 0;
  if (listeners.size > 0) void read();
}

/** Forget the cached answer. The agent configuration changed under us. */
export function resetReadyHarnesses(): void {
  generation += 1;
  cancelRetry();
  attempt = 0;
  publish(NOTHING_YET);
  if (listeners.size > 0) void read();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) window.addEventListener('focus', revalidateReadyHarnesses);
  revalidateReadyHarnesses();
  return () => {
    listeners.delete(listener);
    // Nobody is looking, so stop spending host requests. The next mount
    // revalidates from whatever is cached.
    if (listeners.size === 0) {
      cancelRetry();
      window.removeEventListener('focus', revalidateReadyHarnesses);
    }
  };
}

/** The agents this surface may offer, kept fresh for as long as it is mounted. */
export function useReadyHarnesses(hostId?: string, enabled = true): ReadyHarnesses {
  const remoteHostId = isRemoteHostId(hostId) ? hostId : undefined;
  const useLocalStore = !remoteHostId && enabled;
  const readLocal = useLocalStore ? getLocalSnapshot : getNothingYet;
  const local = useSyncExternalStore(useLocalStore ? subscribe : subscribeToNothing, readLocal, readLocal);
  const [remote, setRemote] = useState<{ hostId: string; inventory: ReadyHarnesses } | null>(null);

  useEffect(() => {
    setRemote(null);
    if (!remoteHostId || !enabled) return;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const readRemote = async (request: number, attempt: number): Promise<void> => {
      const items = await readOnce(remoteHostId);
      if (request !== generation) return;
      const delay = HARNESS_INVENTORY_RETRY_DELAYS_MS[attempt];
      if (!items?.length && delay !== undefined) {
        timer = setTimeout(() => void readRemote(request, attempt + 1), delay);
        return;
      }
      setRemote({ hostId: remoteHostId, inventory: items?.length ? { items, status: 'ready' } : UNAVAILABLE });
    };
    const refresh = () => {
      clearTimeout(timer);
      void readRemote(++generation, 0);
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      generation += 1;
      clearTimeout(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [enabled, remoteHostId]);

  if (!enabled) return UNAVAILABLE;
  if (!remoteHostId) return local;
  return remote?.hostId === remoteHostId ? remote.inventory : NOTHING_YET;
}
