/**
 * The last model catalog each coding agent reported, remembered across launches.
 *
 * A model catalog can only be read by starting the agent inside a worktree, so
 * Home - which has no worktree until a repository is chosen - could not read one
 * at all. The result was a prompt box that offered "Choose model" and no effort
 * meter on the very screen most people start from, while the workspace two
 * clicks away showed both.
 *
 * The honest fix is memory, not invention. Every catalog here was read from the
 * agent itself at some point; nothing is inferred and nothing is fabricated. A
 * cached catalog is only ever a starting point: the moment a real one arrives
 * for that agent it replaces this, and a send always goes through a session
 * whose own catalog is authoritative.
 *
 * A preference, like `last-chat-agent.ts`: `localStorage`, failures swallowed,
 * and losing it degrades to first-run behaviour rather than to an error.
 */
import { useSyncExternalStore } from 'react';

import type { HarnessModel } from '../../../../packages/core/src/harness-host/protocol.js';

const STORAGE_KEY = 'exec.harnessModels';
/** Enough for every agent a person is likely to have installed at once. */
const MAX_HARNESSES = 12;
/** A catalog, not a database. Codex reports six; nobody reports hundreds. */
const MAX_MODELS = 64;

type Catalogs = Readonly<Record<string, HarnessModel[]>>;

const listeners = new Set<() => void>();
const EMPTY: HarnessModel[] = [];
let catalogs: Catalogs = read();

function read(): Catalogs {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return {};
    const valid: Record<string, HarnessModel[]> = {};
    for (const [harnessId, models] of Object.entries(parsed as Record<string, unknown>)) {
      // Stored text is never trusted into a render. A half-written entry from an
      // interrupted quota failure must not become a model with no name.
      if (!Array.isArray(models)) continue;
      const usable = models.filter((model): model is HarnessModel =>
        typeof model === 'object'
        && model !== null
        && typeof (model as HarnessModel).id === 'string'
        && typeof (model as HarnessModel).displayName === 'string');
      if (usable.length > 0) valid[harnessId] = usable.slice(0, MAX_MODELS);
    }
    return valid;
  } catch {
    return {};
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Record a catalog an agent actually reported. Empty answers are not catalogs. */
export function rememberHarnessModels(harnessId: string, models: readonly HarnessModel[]): void {
  if (models.length === 0) return;
  const next: Record<string, HarnessModel[]> = { ...catalogs, [harnessId]: models.slice(0, MAX_MODELS) };
  // Bounded, oldest first. Insertion order is the recency order because a
  // rewritten key keeps its position only if it already existed.
  const keys = Object.keys(next);
  for (const stale of keys.slice(0, Math.max(0, keys.length - MAX_HARNESSES))) delete next[stale];
  catalogs = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(catalogs));
  } catch {
    // A catalog that cannot be saved still serves this session.
  }
  for (const listener of listeners) listener();
}

/**
 * The last catalog this agent reported, or nothing.
 *
 * Only ever a fallback for a surface that cannot read a live one. A caller with
 * a real catalog must always prefer it.
 */
export function useRememberedHarnessModels(harnessId: string | null): HarnessModel[] {
  const store = useSyncExternalStore(subscribe, () => catalogs, () => catalogs);
  return (harnessId ? store[harnessId] : undefined) ?? EMPTY;
}
