/**
 * Refcounted store for decoded textures and parsed GLB prototypes. Bytes are never retained: callers pass them
 * for the first acquisition only, and the decoded value is freed (and its bytes credited) when the last ref goes.
 */
export function createAssetStore({ decodeTexture, parseModel, disposeValue, measureValue, budget }) {
  const entries = new Map();

  async function acquire(kind, id, payload, scope) {
    let entry = entries.get(id);
    if (!entry) {
      if (!payload) throw new Error('asset_missing');
      entry = { kind, refs: 0, value: null, bytes: 0, pending: null };
      entries.set(id, entry);
      entry.pending = (async () => {
        const value = kind === 'texture' ? await decodeTexture(payload.bytes, payload.mime) : await parseModel(payload.bytes);
        entry.value = value;
        entry.bytes = measureValue(kind, value);
        budget.charge(entry.bytes);
        return value;
      })();
    }
    entry.refs += 1;
    scope.add(() => release(id));
    try {
      return await entry.pending;
    } catch (err) {
      scope.dispose();
      throw err;
    }
  }

  function release(id) {
    const entry = entries.get(id);
    if (!entry) return;
    entry.refs -= 1;
    if (entry.refs > 0) return;
    entries.delete(id);
    if (entry.value) { disposeValue(entry.kind, entry.value); budget.credit(entry.bytes); }
  }

  return {
    acquireTexture: (id, payload, scope) => acquire('texture', id, payload, scope),
    acquireModel: (id, payload, scope) => acquire('model', id, payload, scope),
    has: (id) => entries.has(id),
    get size() { return entries.size; },
    clear() { for (const [id, e] of [...entries]) { entries.delete(id); if (e.value) { disposeValue(e.kind, e.value); budget.credit(e.bytes); } } },
  };
}
