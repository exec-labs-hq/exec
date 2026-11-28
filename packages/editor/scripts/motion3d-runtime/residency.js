/**
 * Bounded set of resident clip instances. Authoritative live state is never evicted by count while it is active:
 * callers name the clips they need, and only clips outside that set are evicted (least recently used first).
 */
export function createResidency({ capacity, dispose }) {
  const map = new Map();
  let tick = 0;
  return {
    get size() { return map.size; },
    get(id) { const e = map.get(id); if (e) e.used = ++tick; return e ? e.inst : undefined; },
    ids() { return [...map.keys()]; },
    peek(id) { const e = map.get(id); return e ? e.inst : undefined; },
    add(id, inst) { map.set(id, { inst, used: ++tick }); },
    evict(id) { const e = map.get(id); if (e) { map.delete(id); dispose(e.inst); } },
    /** Evicts least-recently-used clips not in `keep` until one more instance fits. */
    makeRoom(keep) {
      while (map.size >= capacity) {
        let victim = null;
        for (const [id, e] of map) if (!keep.has(id) && (victim === null || e.used < map.get(victim).used)) victim = id;
        if (victim === null) return false;
        this.evict(victim);
      }
      return true;
    },
    clear() { for (const id of [...map.keys()]) this.evict(id); },
  };
}
