export type ByteCacheRemovalReason = 'evict' | 'replace' | 'delete' | 'clear';

export interface BoundedByteCacheOptions<K, V> {
  maxEntries: number;
  maxWeight: number;
  weight: (value: V, key: K) => number;
  dispose?: (value: V, key: K, reason: ByteCacheRemovalReason) => void;
}

interface CacheRecord<V> {
  value: V;
  weight: number;
}

/**
 * Pure TypeScript bounded byte/entry LRU cache for account-scoped media hydration so cold Console
 * boot never imports `@exec-studio/core` before a Canvas tab is opened.
 */
export class BoundedByteCache<K, V> {
  private readonly records = new Map<K, CacheRecord<V>>();
  private totalWeight = 0;

  constructor(private readonly options: BoundedByteCacheOptions<K, V>) {}

  peek(key: K): V | undefined {
    return this.records.get(key)?.value;
  }

  get(key: K): V | undefined {
    const existing = this.records.get(key);
    if (!existing) return undefined;
    this.records.delete(key);
    this.records.set(key, existing);
    return existing.value;
  }

  private safeDispose(value: V, key: K, reason: ByteCacheRemovalReason): void {
    try {
      this.options.dispose?.(value, key, reason);
    } catch {
      /* Disposer faults must never corrupt cache accounting or abort batch cleanup. */
    }
  }

  private evictTo(maxEntries: number, maxWeight: number): Array<{ key: K; value: V; reason: ByteCacheRemovalReason }> {
    const removed: Array<{ key: K; value: V; reason: ByteCacheRemovalReason }> = [];
    while (this.records.size > maxEntries || this.totalWeight > maxWeight) {
      const oldest = this.records.entries().next();
      if (oldest.done) break;
      const [oldestKey, oldestRecord] = oldest.value;
      this.records.delete(oldestKey);
      this.totalWeight -= oldestRecord.weight;
      removed.push({ key: oldestKey, value: oldestRecord.value, reason: 'evict' });
    }
    if (this.records.size === 0) this.totalWeight = 0;
    return removed;
  }

  set(key: K, value: V): boolean {
    const itemWeight = this.options.weight(value, key);
    if (!Number.isSafeInteger(itemWeight) || itemWeight < 0) {
      return false;
    }
    if (this.options.maxEntries <= 0 || itemWeight > this.options.maxWeight) {
      const existing = this.records.get(key);
      if (existing) {
        this.records.delete(key);
        this.totalWeight -= existing.weight;
        if (this.records.size === 0) this.totalWeight = 0;
        if (existing.value !== value) {
          this.safeDispose(existing.value, key, 'replace');
        }
      }
      return false;
    }

    const removed: Array<{ key: K; value: V; reason: ByteCacheRemovalReason }> = [];
    const existing = this.records.get(key);
    if (existing) {
      this.records.delete(key);
      this.totalWeight -= existing.weight;
      if (existing.value !== value) {
        removed.push({ key, value: existing.value, reason: 'replace' });
      }
    }

    removed.push(
      ...this.evictTo(this.options.maxEntries - 1, this.options.maxWeight - itemWeight),
    );

    this.records.set(key, { value, weight: itemWeight });
    this.totalWeight += itemWeight;
    if (this.records.size === 0) this.totalWeight = 0;

    for (const item of removed) {
      this.safeDispose(item.value, item.key, item.reason);
    }
    return true;
  }

  delete(key: K): boolean {
    const existing = this.records.get(key);
    if (!existing) return false;
    this.records.delete(key);
    this.totalWeight -= existing.weight;
    if (this.records.size === 0) this.totalWeight = 0;
    this.safeDispose(existing.value, key, 'delete');
    return true;
  }

  clear(): void {
    const snapshot = [...this.records.entries()];
    this.records.clear();
    this.totalWeight = 0;
    for (const [key, record] of snapshot) {
      this.safeDispose(record.value, key, 'clear');
    }
  }

  *entries(): IterableIterator<[K, V]> {
    for (const [key, record] of this.records.entries()) {
      yield [key, record.value];
    }
  }
}
