/** Ordered, idempotent cleanup list. Anything created during a build registers here so no failure path can leak it. */
export function createScope() {
  const cleanups = [];
  let done = false;
  return {
    get disposed() { return done; },
    add(fn) { if (done) fn(); else cleanups.push(fn); },
    dispose() {
      if (done) return;
      done = true;
      for (let i = cleanups.length - 1; i >= 0; i -= 1) { try { cleanups[i](); } catch { /* keep releasing the rest */ } }
      cleanups.length = 0;
    },
  };
}

const closeImage = (tex) => { const img = tex.image; if (img && typeof img.close === 'function') img.close(); };

/** Disposes every texture (any `*Map` or other texture-valued property) a material owns, then the material. */
export function disposeMaterial(mat) {
  for (const val of Object.values(mat)) {
    if (val && val.isTexture && !(val.userData && val.userData.execShared)) { closeImage(val); val.dispose(); }
  }
  mat.dispose();
}

/** Releases GPU handles held by an object tree: geometry, instance buffers, skeleton and morph textures, materials. */
export function disposeObject(root) {
  root.traverse((o) => {
    if (o.isInstancedMesh) o.dispose();
    if (o.skeleton && typeof o.skeleton.dispose === 'function') o.skeleton.dispose();
    if (o.morphTexture && typeof o.morphTexture.dispose === 'function') o.morphTexture.dispose();
    if (o.geometry) o.geometry.dispose();
    for (const m of Array.isArray(o.material) ? o.material : o.material ? [o.material] : []) disposeMaterial(m);
  });
}

/** Byte estimate for an object tree: attribute and index arrays, instance matrices and unique texture images (with mips). */
export function measureObject(root) {
  let bytes = 0;
  const seen = new Set();
  const addTex = (tex) => {
    if (!tex || seen.has(tex.uuid)) return;
    seen.add(tex.uuid);
    const img = tex.image;
    if (img) bytes += Math.ceil(((img.width || img.naturalWidth || 0) * (img.height || img.naturalHeight || 0) * 16) / 3);
  };
  root.traverse((o) => {
    const g = o.geometry;
    if (g && !seen.has(g.uuid)) {
      seen.add(g.uuid);
      for (const a of Object.values(g.attributes || {})) bytes += (a.array && a.array.byteLength) || 0;
      if (g.index && g.index.array) bytes += g.index.array.byteLength;
    }
    if (o.isInstancedMesh && o.instanceMatrix && o.instanceMatrix.array) bytes += o.instanceMatrix.array.byteLength;
    for (const m of Array.isArray(o.material) ? o.material : o.material ? [o.material] : []) {
      for (const val of Object.values(m)) if (val && val.isTexture && !(val.userData && val.userData.execShared)) addTex(val);
    }
  });
  return bytes;
}

/** Triangle, vertex and draw tallies for one object tree; instanced meshes count every instance. */
export function tallyObject(root) {
  let draws = 0, tris = 0, verts = 0;
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    const pos = o.geometry.attributes && o.geometry.attributes.position, count = pos ? pos.count : 0;
    const t = (o.geometry.index ? o.geometry.index.count : count) / 3, n = o.isInstancedMesh ? o.count : 1;
    draws += 1; verts += count; tris += t * n;
  });
  return { draws, tris, verts };
}
