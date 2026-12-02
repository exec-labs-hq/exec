import { useEffect, useSyncExternalStore } from 'react';

import type { HarnessModel } from '../../../../../../../packages/core/src/harness-host/protocol.js';

const LEGACY_KEY = 'exec.harnessModels';
const SCOPED_KEY = 'exec.harnessModels.byAccount';
const MAX_ACCOUNTS = 8;
const MAX_HARNESSES = 12;
const MAX_MODELS = 64;
const MAX_STORAGE_BYTES = 256 * 1024;
type Catalogs = Readonly<Record<string, HarnessModel[]>>;

const listeners = new Set<() => void>();
const EMPTY: HarnessModel[] = [];
const EMPTY_CATALOGS: Catalogs = {};
let activeScope: string | null | undefined;
let catalogs: Catalogs = readUnscoped();

const validAccountId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 128 && !/\p{Cc}/u.test(value);

function parseCatalogs(parsed: unknown): Record<string, HarnessModel[]> {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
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
}

function readUnscoped(): Catalogs {
  try {
    const raw = window.localStorage.getItem(LEGACY_KEY);
    if (raw === null || raw.length > MAX_STORAGE_BYTES) return EMPTY_CATALOGS;
    return parseCatalogs(JSON.parse(raw));
  } catch {
    return EMPTY_CATALOGS;
  }
}

function readScopedMap(): Record<string, Catalogs> {
  try {
    const raw = window.localStorage.getItem(SCOPED_KEY);
    if (raw === null || raw.length > MAX_STORAGE_BYTES) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, Catalogs> = {};
    for (const [account, item] of Object.entries(parsed)) {
      if (validAccountId(account)) out[account] = parseCatalogs(item);
    }
    return out;
  } catch {
    return {};
  }
}

function notifyListeners(): void {
  for (const listener of listeners) listener();
}

/** Sets the active user scope (`undefined` restores legacy un-scoped mode for tests). */
export function setHarnessModelCacheAccountScope(userId: string | null | undefined): void {
  const next = userId === undefined ? undefined : (validAccountId(userId) ? userId : null);
  if (activeScope === next) return;
  activeScope = next;
  try {
    if (next !== undefined) window.localStorage.removeItem(LEGACY_KEY);
  } catch {
    // Storage errors still isolate in-memory catalogs.
  }
  catalogs = next === undefined ? readUnscoped() : next === null ? EMPTY_CATALOGS : (readScopedMap()[next] ?? EMPTY_CATALOGS);
  notifyListeners();
}

export function useHarnessModelCacheAccountScope(userId: string | null): void {
  setHarnessModelCacheAccountScope(userId);
  useEffect(() => () => setHarnessModelCacheAccountScope(null), []);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function catalogsFor(userId?: string | null): Catalogs {
  if (userId === undefined) return catalogs;
  if (!validAccountId(userId)) return EMPTY_CATALOGS;
  return activeScope === userId ? catalogs : (readScopedMap()[userId] ?? EMPTY_CATALOGS);
}

/** Record only a catalog that a harness actually reported. */
export function rememberHarnessModels(harnessId: string, models: readonly HarnessModel[], userId?: string | null): void {
  if (models.length === 0) return;
  const scope = userId !== undefined ? (validAccountId(userId) ? userId : null) : activeScope;
  if (scope === null) return;
  const current = scope === undefined || scope === activeScope ? catalogs : (readScopedMap()[scope] ?? EMPTY_CATALOGS);
  const next: Record<string, HarnessModel[]> = { ...current, [harnessId]: models.slice(0, MAX_MODELS) };
  const keys = Object.keys(next);
  for (const stale of keys.slice(0, Math.max(0, keys.length - MAX_HARNESSES))) delete next[stale];
  if (scope === undefined || scope === activeScope) catalogs = next;
  try {
    if (scope === undefined) {
      const serialized = JSON.stringify(next);
      if (serialized.length <= MAX_STORAGE_BYTES) window.localStorage.setItem(LEGACY_KEY, serialized);
    } else {
      const entries = Object.entries(readScopedMap()).filter(([key]) => key !== scope);
      entries.push([scope, next]);
      const serialized = JSON.stringify(Object.fromEntries(entries.slice(-MAX_ACCOUNTS)));
      if (serialized.length <= MAX_STORAGE_BYTES) window.localStorage.setItem(SCOPED_KEY, serialized);
    }
  } catch {
    // A catalog that cannot persist still serves this session.
  }
  notifyListeners();
}

export function useRememberedHarnessModels(harnessId: string | null, userId?: string | null): HarnessModel[] {
  const store = useSyncExternalStore(subscribe, () => catalogsFor(userId), () => EMPTY_CATALOGS);
  return (harnessId ? store[harnessId] : undefined) ?? EMPTY;
}

export function useRememberedCatalogs(userId?: string | null): Catalogs {
  return useSyncExternalStore(subscribe, () => catalogsFor(userId), () => EMPTY_CATALOGS);
}

export function rememberedHarnessModels(harnessId: string, userId?: string | null): HarnessModel[] {
  return catalogsFor(userId)[harnessId] ?? EMPTY;
}
