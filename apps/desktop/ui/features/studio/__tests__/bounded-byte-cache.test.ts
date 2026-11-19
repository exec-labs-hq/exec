import { describe, expect, it, vi } from 'vitest';
import { BoundedByteCache, type ByteCacheRemovalReason } from '../runtime/bounded-byte-cache.js';

describe('BoundedByteCache disposer fault isolation and weight accounting', () => {
  it('isolates throwing disposers across overwrite, eviction, oversize overwrite, delete, and clear', () => {
    const calls: Array<{ key: string; value: { bytes: number; id: string }; reason: ByteCacheRemovalReason }> = [];
    const dispose = vi.fn((value: { bytes: number; id: string }, key: string, reason: ByteCacheRemovalReason) => {
      calls.push({ key, value, reason });
      throw new Error(`dispose failed:${key}:${reason}`);
    });

    const cache = new BoundedByteCache<string, { bytes: number; id: string }>({
      maxEntries: 2,
      maxWeight: 100,
      weight: (v) => v.bytes,
      dispose,
    });

    expect(cache.set('a', { bytes: 40, id: 'a1' })).toBe(true);
    // Overwrite 'a' -> disposer throws on 'replace', must not throw or corrupt weight (50).
    expect(cache.set('a', { bytes: 50, id: 'a2' })).toBe(true);
    expect(cache.get('a')?.id).toBe('a2');

    // Insert 'b' (40) -> totalWeight = 90.
    expect(cache.set('b', { bytes: 40, id: 'b1' })).toBe(true);

    // Insert 'c' (30) -> evicts LRU 'a' (50), disposer throws on 'evict', weight becomes 40 + 30 = 70.
    expect(cache.set('c', { bytes: 30, id: 'c1' })).toBe(true);
    expect(cache.peek('a')).toBeUndefined();
    expect([...cache.entries()].map(([k]) => k)).toEqual(['b', 'c']);

    // Oversize overwrite on 'b' (120 > maxWeight 100) -> removes stale 'b' ('replace'), swallows disposer throw, returns false!
    expect(cache.set('b', { bytes: 120, id: 'b-huge' })).toBe(false);
    expect(cache.peek('b')).toBeUndefined();

    // Since 'b' (40) was cleanly deducted, a 70-byte entry 'd' now fits alongside 'c' (30): 30 + 70 = 100!
    expect(cache.set('d', { bytes: 70, id: 'd1' })).toBe(true);
    expect(cache.peek('c')?.id).toBe('c1');
    expect(cache.peek('d')?.id).toBe('d1');

    // Delete 'c' -> disposer throws on 'delete', must return true and deduct 30 bytes!
    expect(cache.delete('c')).toBe(true);
    expect(cache.peek('c')).toBeUndefined();

    // Add 'e' (30) alongside 'd' (70), then clear() -> first disposer throws, second entry MUST still be disposed!
    expect(cache.set('e', { bytes: 30, id: 'e1' })).toBe(true);
    expect(() => cache.clear()).not.toThrow();
    expect([...cache.entries()]).toEqual([]);

    const clearDisposedKeys = calls.filter((c) => c.reason === 'clear').map((c) => c.key);
    expect(clearDisposedKeys).toEqual(['d', 'e']);
  });
});
