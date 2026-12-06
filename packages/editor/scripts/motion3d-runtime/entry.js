import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MAX_AGGREGATE_GPU_BYTES, MAX_CONCURRENT_3D_CLIPS, MAX_TEXTURE_EDGE_PX } from '../../src/scene3d/types.ts';
import { createAssetStore } from './assets.js';
import { createBudget } from './budget.js';
import { buildClip } from './build.js';
import { capDims } from './dims.js';
import { applyEnvironment, applyState, sampleClip } from './frame.js';
import { createResidency } from './residency.js';
import { disposeObject, measureObject } from './scope.js';

export function bootRealm(env = {}) {
  const win = env.win || globalThis.window, doc = env.doc || (win && win.document);
  if (!win || !doc) return;
  const createImageBitmapFn = env.createImageBitmap || globalThis.createImageBitmap;
  const makeRenderer = env.makeRenderer || ((cv, ctx) => new THREE.WebGLRenderer({ canvas: cv, context: ctx, alpha: true, premultipliedAlpha: true, antialias: true, preserveDrawingBuffer: true }));

  let token = '';
  const budget = createBudget(MAX_AGGREGATE_GPU_BYTES);
  let renderer = null, glCanvas = null, epoch = 0, fps = 30, contextLost = false, bufferBytes = 0, sizeKey = '';

  async function decodeTexture(bytes, mime) {
    const blob = new Blob([bytes], { type: mime || 'image/png' }), img = await createImageBitmapFn(blob);
    if (img.width > MAX_TEXTURE_EDGE_PX || img.height > MAX_TEXTURE_EDGE_PX) { img.close(); throw new Error('resource_limit'); }
    const tex = new THREE.Texture(img);
    tex.colorSpace = THREE.SRGBColorSpace; tex.needsUpdate = true; tex.userData.execShared = true;
    return tex;
  }
  const parseModel = env.parseModel || ((bytes) => new Promise((resolve, reject) => {
    const loader = new GLTFLoader();
    loader.register((parser) => { parser.textureLoader = new THREE.TextureLoader(parser.options.manager); return { name: 'exec-tex' }; });
    loader.parse(bytes, '', resolve, (err) => reject(err || new Error('glb_parse')));
  }));
  const store = createAssetStore({
    decodeTexture, parseModel, budget,
    measureValue: (kind, v) => (kind === 'texture' ? Math.ceil((v.image.width * v.image.height * 16) / 3) : measureObject(v.scene)),
    disposeValue: (kind, v) => { if (kind === 'texture') { if (v.image && v.image.close) v.image.close(); v.dispose(); } else disposeObject(v.scene); },
  });
  const residency = createResidency({ capacity: MAX_CONCURRENT_3D_CLIPS, dispose: (inst) => inst.dispose() });
  const post = (msg, xfer) => win.parent.postMessage({ source: 'exec-motion3d-realm', token, ...msg }, '*', xfer || []);
  const resident = () => residency.ids().map((id) => [id, residency.peek(id).revision]);
  const releaseAll = () => { residency.clear(); store.clear(); budget.reset(); bufferBytes = 0; sizeKey = ''; if (scratch) { scratch.width = 0; scratch.height = 0; } };
  // createImageBitmap(webglCanvas) returned the first frame it ever saw on a hosted macOS runner (30 of 30 reads, any wait),
  // while drawing the canvas onto a 2D canvas first was fresh every time. So the bitmap is taken from this 2D copy.
  let scratch = null;
  async function snapshotGl(w, h) {
    if (!scratch) scratch = doc.createElement('canvas');
    if (scratch.width !== w) scratch.width = w;
    if (scratch.height !== h) scratch.height = h;
    const c2d = scratch.getContext('2d');
    c2d.clearRect(0, 0, w, h); c2d.drawImage(glCanvas, 0, 0);
    return createImageBitmapFn(scratch);
  }

  function ensureRenderer() {
    if (renderer && !contextLost && !renderer.getContext().isContextLost()) return true;
    releaseAll();
    if (renderer) { try { renderer.dispose(); } catch { /* already gone */ } renderer = null; }
    if (glCanvas && glCanvas.parentNode) glCanvas.parentNode.removeChild(glCanvas);
    const seed = !glCanvas && typeof doc.getElementById === 'function' ? doc.getElementById('gl') : null;
    glCanvas = seed || doc.createElement('canvas');
    glCanvas.width = 1; glCanvas.height = 1;
    if (!seed && doc.body) doc.body.appendChild(glCanvas);
    glCanvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); contextLost = true; post({ type: 'telemetry', epoch, event: 'context_loss' }); });
    const ctx = glCanvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: true, preserveDrawingBuffer: true, depth: true, stencil: false });
    if (!ctx) return false;
    renderer = makeRenderer(glCanvas, ctx);
    renderer.outputColorSpace = THREE.SRGBColorSpace; contextLost = false;
    return true;
  }

  function sizeRenderer(w, h) {
    if (sizeKey === `${w}x${h}`) return;
    budget.credit(bufferBytes); bufferBytes = 0;
    const next = w * h * 8;
    budget.charge(next); bufferBytes = next;
    renderer.setSize(w, h, false); sizeKey = `${w}x${h}`;
  }

  async function renderBatch(msg) {
    if (!ensureRenderer()) { post({ type: 'frame-error', epoch: msg.epoch, seq: msg.seq, event: 'gpu_unavailable', resident: [] }); return; }
    const keep = new Set(msg.requests.map((r) => r.compId)), fail = (event) => post({ type: 'frame-error', epoch: msg.epoch, seq: msg.seq, event, resident: resident() });
    for (const r of msg.requests) { const cur = residency.peek(r.compId); if (cur && cur.revision !== r.revision) residency.evict(r.compId); }
    const missing = msg.requests.filter((r) => !residency.peek(r.compId));
    if (missing.some((r) => !r.clip)) { fail('need_assets'); return; }
    for (const r of missing) {
      if (!residency.makeRoom(keep)) { fail('resource_limit'); return; }
      try {
        const clip = { ...r.clip, peaksBytes: r.peaks };
        const inst = await buildClip({ store, budget }, clip, new Map((r.assets || []).map((a) => [a.id, a])));
        residency.add(r.compId, inst);
      } catch (err) { fail(err && err.message === 'resource_limit' ? 'resource_limit' : 'refused'); return; }
      r.assets = null; r.peaks = null;
    }
    const out = [], xfer = [];
    try {
      for (const req of msg.requests) {
        const inst = residency.get(req.compId), { width, height } = capDims(req.width, req.height);
        sizeRenderer(width, height);
        const st = sampleClip(inst.clip, msg.frame, fps, inst.peaks, inst.glbDur);
        applyEnvironment(renderer, st.environment);
        const cam = applyState(inst, st, width / Math.max(1, height));
        renderer.render(inst.scene, cam);
        if (contextLost || renderer.getContext().isContextLost()) { for (const b of out) b.bitmap.close(); contextLost = true; fail('context_loss'); return; }
        const bitmap = await snapshotGl(width, height);
        out.push({ compId: req.compId, revision: req.revision, bitmap }); xfer.push(bitmap);
      }
    } catch (err) { for (const b of out) b.bitmap.close(); fail(err && err.message === 'resource_limit' ? 'resource_limit' : 'refused'); return; }
    post({ type: 'frame', epoch: msg.epoch, seq: msg.seq, frame: msg.frame, bitmaps: out, resident: resident() }, xfer);
  }

  function handle(d) {
    if (d.type === 'dispose') {
      releaseAll();
      if (renderer) { try { renderer.dispose(); renderer.forceContextLoss(); } catch { /* best effort */ } renderer = null; }
      post({ type: 'disposed', epoch: d.epoch });
      return Promise.resolve();
    }
    if (d.type === 'init') {
      epoch = d.epoch; fps = d.fps || 30; releaseAll();
      if (!ensureRenderer()) post({ type: 'init-error', epoch, event: 'gpu_unavailable' }); else post({ type: 'init-ok', epoch });
      return Promise.resolve();
    }
    return d.type === 'render' && d.epoch === epoch ? renderBatch(d) : Promise.resolve();
  }

  let queue = Promise.resolve();
  win.addEventListener('message', (ev) => {
    const d = ev.data;
    if (ev.source !== win.parent || !d || d.source !== 'exec-motion3d-host') return;
    if (!token && d.type === 'init' && typeof d.token === 'string' && d.token.length >= 4) token = d.token;
    if (!token || d.token !== token) return;
    queue = queue.then(() => handle(d)).catch(() => {});
  });
  win.addEventListener('pagehide', () => {
    releaseAll();
    if (renderer) { try { renderer.forceContextLoss(); } catch { /* page is going away */ } renderer = null; }
  });
  win.parent.postMessage({ source: 'exec-motion3d-realm', type: 'boot' }, '*');
}
if (typeof window !== 'undefined' && window.document) bootRealm();
