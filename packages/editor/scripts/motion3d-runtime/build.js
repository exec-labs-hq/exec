import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { evaluateScene3DAtTime } from '../../src/scene3d/sampler.ts';
import { mulberry32, eulerXYZDegToQuat } from '../../src/scene3d/math.ts';
import { MAX_DECODED_TRIANGLES, MAX_DECODED_VERTICES, MAX_DRAW_CALLS } from '../../src/scene3d/types.ts';
import { makePrimGeom } from './geometry.js';
import { createScope, disposeMaterial, measureObject, tallyObject } from './scope.js';

const DEG = Math.PI / 180;

function makeLight(l) {
  if (l.kind === 'ambient') return new THREE.AmbientLight(l.color, l.intensity);
  if (l.kind === 'hemisphere') return new THREE.HemisphereLight(l.color, l.groundColor || '#202430', l.intensity);
  if (l.kind === 'directional') return new THREE.DirectionalLight(l.color, l.intensity);
  if (l.kind === 'spot') return new THREE.SpotLight(l.color, l.intensity, l.distance || 0, (l.angleDeg ?? 35) * DEG, l.penumbra ?? 0.3);
  return new THREE.PointLight(l.color, l.intensity, l.distance || 0);
}

function makeMaterial(m, map) {
  const common = { color: m.color, opacity: m.opacity, transparent: m.opacity < 1, map };
  const mat = m.preset === 'unlit' ? new THREE.MeshBasicMaterial(common)
    : m.preset === 'glass' ? new THREE.MeshPhysicalMaterial({ ...common, opacity: Math.min(m.opacity, 0.88), transparent: true, roughness: m.roughness, metalness: m.metalness, transmission: 0.6, ior: 1.45 })
      : new THREE.MeshStandardMaterial({ ...common, roughness: m.roughness, metalness: m.metalness });
  if (m.emissive && mat.emissive) { mat.emissive.set(m.emissive); mat.emissiveIntensity = m.emissiveIntensity ?? 1; }
  mat.side = m.doubleSided ? THREE.DoubleSide : THREE.FrontSide;
  return mat;
}

function makeParticles(n, st, mat, seed, scope, budget) {
  const geom = makePrimGeom(n.shape, [1, 1, 1], true), im = new THREE.InstancedMesh(geom, mat, n.count);
  const rng = mulberry32((seed + (n.seedOffset || 0)) >>> 0), m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), pv = new THREE.Vector3(), sv = new THREE.Vector3();
  scope.add(() => { im.dispose(); geom.dispose(); });
  for (let i = 0; i < n.count; i += 1) {
    pv.set((rng() - 0.5) * n.spread[0], (rng() - 0.5) * n.spread[1], (rng() - 0.5) * n.spread[2]);
    const rq = eulerXYZDegToQuat([rng() * 360, rng() * 360, rng() * 360]), s = Math.max(1e-4, st.instanceScale * (0.5 + rng()));
    q.set(rq[0], rq[1], rq[2], rq[3]); sv.set(s, s, s); m4.compose(pv, q, sv); im.setMatrixAt(i, m4);
  }
  im.instanceMatrix.needsUpdate = true;
  budget.charge(measureObject(im), scope);
  return im;
}

/**
 * Builds one clip. Every created handle registers on a scope, so a failure at any step (resource limit, decode error,
 * missing asset) releases everything created so far. Asset refs are taken through the shared refcounted store.
 */
export async function buildClip({ store, budget }, clip, payloads) {
  const scope = createScope();
  try {
    const sc = clip.scene, st0 = evaluateScene3DAtTime(sc, { sourceTimeMs: 0, params: clip.params });
    const payload = (key) => (key && clip.resolvedAssets ? payloads.get(clip.resolvedAssets[key]) : undefined);
    const texFor = (key) => (key && payload(key) ? store.acquireTexture(clip.resolvedAssets[key], payload(key), scope) : Promise.resolve(null));
    const scene = new THREE.Scene(), lightObjs = new Map(), matObjs = new Map(), nodeObjs = new Map(), mixers = new Map(), glbDur = {};
    for (const l of st0.lights) { const o = makeLight(l); scene.add(o); if (o.target) scene.add(o.target); lightObjs.set(l.id, o); }
    for (const m of st0.materials) {
      const mat = makeMaterial(m, await texFor(m.textureAssetKey));
      scope.add(() => disposeMaterial(mat)); matObjs.set(m.id, mat);
    }
    const fallback = new THREE.MeshStandardMaterial({ color: '#94a3b8', roughness: 0.45, metalness: 0.2 });
    scope.add(() => fallback.dispose());
    let draws = 0, tris = 0, verts = 0;
    const tally = (obj) => { const t = tallyObject(obj); draws += t.draws; tris += t.tris; verts += t.verts; };
    for (const n of st0.nodes) {
      const mat = (n.materialId && matObjs.get(n.materialId)) || fallback;
      let obj;
      if (n.kind === 'group') obj = new THREE.Group();
      else if (n.kind === 'primitive') {
        const geom = makePrimGeom(n.shape, n.size); scope.add(() => geom.dispose());
        obj = new THREE.Mesh(geom, mat); budget.charge(measureObject(obj), scope); tally(obj);
      } else if (n.kind === 'image-plane') {
        const map = await texFor(n.textureAssetKey), geom = new THREE.PlaneGeometry(n.width, n.height), pm = new THREE.MeshBasicMaterial({ map, transparent: true, side: THREE.DoubleSide });
        scope.add(() => { geom.dispose(); pm.dispose(); });
        obj = new THREE.Mesh(geom, pm); budget.charge(measureObject(obj), scope); tally(obj);
      } else if (n.kind === 'instanced-particles') { obj = makeParticles(n, n, mat, sc.seed, scope, budget); tally(obj); }
      else {
        obj = new THREE.Group();
        const id = clip.resolvedAssets && clip.resolvedAssets[n.modelAssetKey], data = id && payloads.get(id);
        if (id && (data || store.has(id))) {
          const gltf = await store.acquireModel(id, data, scope), inst = cloneSkinned(gltf.scene);
          scope.add(() => inst.traverse((o) => { if (o.skeleton) o.skeleton.dispose(); }));
          obj.add(inst); tally(inst);
          const anim = gltf.animations && gltf.animations.length && n.clipIndex !== null ? gltf.animations[n.clipIndex ?? 0] : null;
          if (anim) {
            const mx = new THREE.AnimationMixer(inst); mx.clipAction(anim).play(); mixers.set(n.id, mx); glbDur[n.id] = anim.duration;
            scope.add(() => { mx.stopAllAction(); mx.uncacheRoot(inst); });
          }
        }
      }
      nodeObjs.set(n.id, obj);
    }
    if (draws > MAX_DRAW_CALLS || tris > MAX_DECODED_TRIANGLES || verts > MAX_DECODED_VERTICES) throw new Error('resource_limit');
    for (const n of st0.nodes) (n.parentId && nodeObjs.get(n.parentId) ? nodeObjs.get(n.parentId) : scene).add(nodeObjs.get(n.id));
    const pCam = new THREE.PerspectiveCamera(40, 16 / 9, 0.1, 100), oCam = new THREE.OrthographicCamera(-2, 2, 2, -2, 0.1, 100);
    const peaks = clip.peaksBytes ? new Uint8Array(clip.peaksBytes) : undefined;
    return { clip, revision: clip.revision, scene, pCam, oCam, lightObjs, matObjs, nodeObjs, mixers, glbDur, peaks, dispose: () => scope.dispose() };
  } catch (err) {
    scope.dispose();
    throw err;
  }
}
