/** Aggregate GPU byte accounting. `charge` fails closed once the shared limit would be exceeded. */
export function createBudget(limit) {
  let total = 0;
  return {
    get total() { return total; },
    charge(bytes, scope) {
      const n = Math.max(0, Math.ceil(bytes) || 0);
      total += n;
      if (scope) scope.add(() => { total = Math.max(0, total - n); });
      if (total > limit) throw new Error('resource_limit');
      return n;
    },
    credit(bytes) { total = Math.max(0, total - Math.max(0, Math.ceil(bytes) || 0)); },
    reset() { total = 0; },
  };
}
