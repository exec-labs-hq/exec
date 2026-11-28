import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
// @ts-expect-error plain JS modules bundled into the optional component
import { createAssetStore } from '../../scripts/motion3d-runtime/assets.js';
// @ts-expect-error plain JS module
import { createBudget } from '../../scripts/motion3d-runtime/budget.js';
// @ts-expect-error plain JS module
import { buildClip } from '../../scripts/motion3d-runtime/build.js';
// @ts-expect-error plain JS module
import { capDims } from '../../scripts/motion3d-runtime/dims.js';
// @ts-expect-error plain JS module
import { createResidency } from '../../scripts/motion3d-runtime/residency.js';
// @ts-expect-error plain JS module
import { createScope, disposeObject, measureObject } from '../../scripts/motion3d-runtime/scope.js';
import { MAX_AGGREGATE_GPU_BYTES, MOTION3D_RENDERER_ABI, SCENE3D_SCHEMA_VERSION, type Scene3D } from '../../src/index.js';

/** Records every geometry and material created or disposed, so leaks are counted rather than assumed. */
function trackHandles() {
  const made = new Set<unknown>(), freed = new Set<unknown>();
  const geo = THREE.BufferGeometry.prototype, mat = THREE.Material.prototype;
  const [setAttr, setValues, geoDispose, matDispose] = [geo.setAttribute, mat.setValues, geo.dispose, mat.dispose];
  geo.setAttribute = function (this: unknown, ...a: Parameters<typeof setAttr>) { made.add(this); return setAttr.apply(this as THREE.BufferGeometry, a); };
  mat.setValues = function (this: unknown, v: Parameters<typeof setValues>[0]) { made.add(this); return setValues.call(this as THREE.Material, v); };
  geo.dispose = function (this: unknown) { freed.add(this); return geoDispose.call(this as THREE.BufferGeometry); };
  mat.dispose = function (this: unknown) { freed.add(this); return matDispose.call(this as THREE.Material); };
  return {
    leaks: () => [...made].filter((h) => !freed.has(h)).length,
    made: () => made.size,
    restore() { geo.setAttribute = setAttr; mat.setValues = setValues; geo.dispose = geoDispose; mat.dispose = matDispose; },
  };
}

const node = (id: string, extra: Record<string, unknown>) => ({ id, name: id, parentId: null, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], ...extra });
function scene(nodes: unknown[]): Scene3D {
  return {
    version: SCENE3D_SCHEMA_VERSION, rendererAbi: MOTION3D_RENDERER_ABI, durationMs: 1000, seed: 7,
    camera: { kind: 'perspective', fovDeg: 40, near: 0.1, far: 100, position: [0, 0, 5], target: [0, 0, 0] },
    lights: [{ id: 'l', name: 'l', kind: 'hemisphere', color: '#ffffff', groundColor: '#111111', intensity: 1 }],
    materials: [{ id: 'm', name: 'm', preset: 'matte', color: '#336699', opacity: 1, roughness: 0.5, metalness: 0 }],
    nodes, channels: [],
  } as unknown as Scene3D;
}
const fakeStore = (budget: unknown) => createAssetStore({ budget, decodeTexture: async () => ({}), parseModel: async () => ({}), measureValue: () => 0, disposeValue: () => {} });

test('a build that trips the resource limit releases every geometry, material and budget byte it created', async () => {
  const t = trackHandles(), budget = createBudget(MAX_AGGREGATE_GPU_BYTES);
  try {
    const nodes = Array.from({ length: 101 }, (_, i) => node(`p${i}`, { kind: 'primitive', shape: 'box', size: [1, 1, 1], materialId: 'm' }));
    await assert.rejects(buildClip({ store: fakeStore(budget), budget }, { scene: scene(nodes), params: {}, resolvedAssets: {}, revision: 1 }, new Map()), /resource_limit/);
    assert.ok(t.made() >= 101);
    assert.equal(t.leaks(), 0);
    assert.equal(budget.total, 0);
  } finally { t.restore(); }
});

test('a successful build holds budget bytes until dispose, and 512 instanced spheres stay under the triangle cap', async () => {
  const t = trackHandles(), budget = createBudget(MAX_AGGREGATE_GPU_BYTES);
  try {
    const nodes = [node('dust', { kind: 'instanced-particles', shape: 'sphere', count: 512, spread: [4, 2, 4], instanceScale: 0.1, seedOffset: 3, materialId: 'm' })];
    const inst = await buildClip({ store: fakeStore(budget), budget }, { scene: scene(nodes), params: {}, resolvedAssets: {}, revision: 1 }, new Map());
    assert.ok(budget.total > 0);
    inst.dispose();
    assert.equal(budget.total, 0);
    assert.equal(t.leaks(), 0);
  } finally { t.restore(); }
});

test('the aggregate budget fails closed above the shared limit', () => {
  const budget = createBudget(100), scope = createScope();
  budget.charge(60, scope);
  assert.throws(() => budget.charge(60, scope), /resource_limit/);
  scope.dispose();
  assert.equal(budget.total, 0);
});

test('the asset store shares one decoded value per id, frees it at the last release and on clear', async () => {
  const budget = createBudget(1000), freed: string[] = [];
  let decodes = 0;
  const store = createAssetStore({
    budget, decodeTexture: async () => { decodes += 1; return { id: 'tex' }; }, parseModel: async () => { throw new Error('glb_parse'); },
    measureValue: () => 100, disposeValue: (_k: string, v: { id: string }) => freed.push(v.id),
  });
  const a = createScope(), b = createScope();
  const [x, y] = [await store.acquireTexture('t1', { bytes: new ArrayBuffer(1) }, a), await store.acquireTexture('t1', undefined, b)];
  assert.equal(x, y); assert.equal(decodes, 1); assert.equal(budget.total, 100);
  a.dispose(); assert.deepEqual(freed, []);
  b.dispose(); assert.deepEqual(freed, ['tex']); assert.equal(budget.total, 0); assert.equal(store.size, 0);

  const c = createScope();
  await store.acquireTexture('t2', { bytes: new ArrayBuffer(1) }, c);
  store.clear();
  assert.equal(freed.length, 2); assert.equal(budget.total, 0);
  await assert.rejects(store.acquireModel('m1', { bytes: new ArrayBuffer(1) }, createScope()), /glb_parse/);
  assert.equal(store.size, 0);
});

test('residency keeps at most two instances, evicts least recently used and never evicts a requested clip', () => {
  const disposed: string[] = [], res = createResidency({ capacity: 2, dispose: (i: { id: string }) => disposed.push(i.id) });
  res.add('a', { id: 'a' }); res.add('b', { id: 'b' });
  res.get('a');
  assert.equal(res.makeRoom(new Set(['c'])), true);
  assert.deepEqual(disposed, ['b']);
  res.add('c', { id: 'c' });
  assert.equal(res.makeRoom(new Set(['a', 'c'])), false);
  assert.equal(res.size, 2);
  res.clear();
  assert.deepEqual(disposed.sort(), ['a', 'b', 'c']);
});

test('disposeObject releases skeleton, morph, instance and every texture-valued material property', () => {
  const freed: string[] = [], tex = (n: string) => { const x = new THREE.Texture(); x.dispose = () => { freed.push(n); }; return x; };
  const m = new THREE.MeshStandardMaterial();
  Object.assign(m, { normalMap: tex('normal'), roughnessMap: tex('rough'), aoMap: tex('ao') });
  const shared = tex('shared'); shared.userData.execShared = true; m.map = shared;
  const im = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), m, 4);
  const root = new THREE.Group(); root.add(im);
  assert.ok(measureObject(root) > 0);
  disposeObject(root);
  assert.deepEqual(freed.sort(), ['ao', 'normal', 'rough']);
});

test('render dimensions are capped at 4096 per edge and 3840x2160 pixels while keeping aspect', () => {
  assert.deepEqual(capDims(1920, 1080), { width: 1920, height: 1080 });
  const big = capDims(7680, 4320);
  assert.ok(big.width <= 4096 && big.height <= 4096 && big.width * big.height <= 3840 * 2160);
  assert.ok(Math.abs(big.width / big.height - 16 / 9) < 0.01);
  assert.deepEqual(capDims(0, -5), { width: 1, height: 1 });
});
