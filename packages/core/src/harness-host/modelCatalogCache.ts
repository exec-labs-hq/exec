/**
 * Bounded TTL + single-flight cache for discovered harness model catalogs.
 *
 * Entries and in-flight loads are keyed by harness and canonical worktree, so a
 * catalog discovered in one worktree is never served to another. Invalidating a
 * harness clears every worktree for it.
 */

import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';

import type { HarnessModel } from './protocol.js';

export const DEFAULT_MODEL_CATALOG_TTL_MS = 5 * 60_000;
export const DEFAULT_MODEL_CATALOG_MAX_ENTRIES = 64;

interface CachedCatalogEntry {
  readonly models: readonly HarnessModel[];
  readonly expiresAtMs: number;
}

export function canonicalWorktree(worktreePath: string): string {
  if (worktreePath === '') return '';
  try {
    return realpathSync(worktreePath);
  } catch {
    return resolve(worktreePath);
  }
}

const SEPARATOR = '\0';
const keyOf = (harnessId: string, worktreePath: string): string =>
  `${harnessId}${SEPARATOR}${canonicalWorktree(worktreePath)}`;
const belongsTo = (key: string, harnessId: string): boolean => key.startsWith(`${harnessId}${SEPARATOR}`);

export class HarnessModelCatalogCache {
  private readonly entries = new Map<string, CachedCatalogEntry>();
  private readonly inFlight = new Map<string, Promise<HarnessModel[]>>();
  private readonly generations = new Map<string, number>();

  constructor(
    private readonly ttlMs = DEFAULT_MODEL_CATALOG_TTL_MS,
    private readonly maxEntries = DEFAULT_MODEL_CATALOG_MAX_ENTRIES,
  ) {}

  get(harnessId: string, worktreePath: string, nowMs = Date.now()): HarnessModel[] | undefined {
    const key = keyOf(harnessId, worktreePath);
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (nowMs >= entry.expiresAtMs) {
      this.entries.delete(key);
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return [...entry.models];
  }

  set(harnessId: string, worktreePath: string, models: readonly HarnessModel[], nowMs = Date.now()): void {
    if (models.length === 0) return;
    const key = keyOf(harnessId, worktreePath);
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, { models: [...models], expiresAtMs: nowMs + this.ttlMs });
  }

  async getOrLoad(
    harnessId: string,
    worktreePath: string,
    loader: () => Promise<HarnessModel[]>,
    nowMs = Date.now(),
  ): Promise<HarnessModel[]> {
    const cached = this.get(harnessId, worktreePath, nowMs);
    if (cached) return cached;

    const key = keyOf(harnessId, worktreePath);
    const active = this.inFlight.get(key);
    if (active) return active.then((models) => [...models]);

    const startGeneration = this.generations.get(harnessId) ?? 0;
    const promise = loader()
      .then((models) => {
        if (models.length > 0 && (this.generations.get(harnessId) ?? 0) === startGeneration) {
          this.set(harnessId, worktreePath, models, nowMs);
        }
        return models;
      })
      .finally(() => {
        if (this.inFlight.get(key) === promise) this.inFlight.delete(key);
      });

    this.inFlight.set(key, promise);
    return [...(await promise)];
  }

  invalidate(harnessId?: string): void {
    const matches = (key: string): boolean => harnessId === undefined || belongsTo(key, harnessId);
    if (harnessId === undefined) {
      for (const key of [...this.entries.keys(), ...this.inFlight.keys()]) {
        const id = key.slice(0, key.indexOf(SEPARATOR));
        this.generations.set(id, (this.generations.get(id) ?? 0) + 1);
      }
    } else {
      this.generations.set(harnessId, (this.generations.get(harnessId) ?? 0) + 1);
    }
    for (const key of [...this.entries.keys()]) if (matches(key)) this.entries.delete(key);
    for (const key of [...this.inFlight.keys()]) if (matches(key)) this.inFlight.delete(key);
  }
}
