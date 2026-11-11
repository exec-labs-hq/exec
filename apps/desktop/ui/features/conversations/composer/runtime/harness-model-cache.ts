import { useSyncExternalStore } from 'react';

import type { HarnessModel } from '../../../../../../../packages/core/src/harness-host/protocol.js';

const STORAGE_KEY = 'exec.harnessModels';
const MAX_HARNESSES = 12;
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
  return () => listeners.delete(listener);
}

/** Record only a catalog that a harness actually reported. */
export function rememberHarnessModels(harnessId: string, models: readonly HarnessModel[]): void {
  if (models.length === 0) return;
  const next: Record<string, HarnessModel[]> = { ...catalogs, [harnessId]: models.slice(0, MAX_MODELS) };
  const keys = Object.keys(next);
  for (const stale of keys.slice(0, Math.max(0, keys.length - MAX_HARNESSES))) delete next[stale];
  catalogs = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(catalogs));
  } catch {
    // A catalog that cannot persist still serves this session.
  }
  for (const listener of listeners) listener();
}

/** A fallback for surfaces without a worktree to load a live catalog. */
export function useRememberedHarnessModels(harnessId: string | null): HarnessModel[] {
  const store = useSyncExternalStore(subscribe, () => catalogs, () => catalogs);
  return (harnessId ? store[harnessId] : undefined) ?? EMPTY;
}

/** Every catalog remembered so far, for a surface that offers more than one agent at once. */
export function useRememberedCatalogs(): Catalogs {
  return useSyncExternalStore(subscribe, () => catalogs, () => catalogs);
}

/** The catalog remembered for one agent, read now. For code that runs when something is sent, not when it renders. */
export function rememberedHarnessModels(harnessId: string): HarnessModel[] {
  return catalogs[harnessId] ?? EMPTY;
}
