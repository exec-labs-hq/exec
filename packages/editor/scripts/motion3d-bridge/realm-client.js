export const BOOT_TIMEOUT_MS = 8000, INIT_TIMEOUT_MS = 10000, BUILD_TIMEOUT_MS = 20000, DISPOSE_ACK_MS = 200;

const defaultToken = () => { const a = new Uint8Array(16); globalThis.crypto.getRandomValues(a); return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join(''); };

/**
 * Owns the sandboxed 3D realm iframe: a closed shadow-root mount, a per-instance capability token, an epoch that
 * invalidates stale work, and bounded boot, init, build and dispose waits. Timers and fetch are injectable for tests.
 */
export function createRealmClient(opts) {
  const { win, doc, realmUrl, fps, emit, fetchBytes, frameTimeoutMs } = opts;
  const timers = opts.timers || { set: (f, ms) => setTimeout(f, ms), clear: (id) => clearTimeout(id) };
  const makeToken = opts.makeToken || defaultToken;
  let epoch = 0, seq = 0, token = '', mount = null, frame = null, initPromise = null, initWaiter = null, pending = null, ready = false;
  const mirror = new Map();

  const send = (msg, xfer) => { if (frame && frame.contentWindow) frame.contentWindow.postMessage({ source: 'exec-motion3d-host', token, ...msg }, '*', xfer || []); };
  const fromRealm = (ev, d) => frame && ev.source === frame.contentWindow && d && d.source === 'exec-motion3d-realm' && d.token === token;

  function removeMount() {
    const m = mount; mount = null; frame = null; ready = false; mirror.clear();
    if (m) { try { m.remove(); } catch { /* already detached */ } }
  }

  function ensureInit() {
    if (initPromise) return initPromise;
    const myEpoch = ++epoch;
    let promise;
    promise = new Promise((resolve, reject) => {
      token = makeToken();
      mount = doc.createElement('div'); mount.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;overflow:hidden;pointer-events:none;';
      const shadow = mount.attachShadow({ mode: 'closed' });
      frame = doc.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts'); frame.setAttribute('aria-hidden', 'true'); frame.tabIndex = -1;
      frame.style.cssText = 'width:1px;height:1px;border:0;opacity:0;pointer-events:none;';
      let phase = 'boot', timer = null;
      const finish = (err) => { timers.clear(timer); win.removeEventListener('message', onMsg); initWaiter = null; if (err) reject(err); else resolve(); };
      const arm = (ms, event) => { timers.clear(timer); timer = timers.set(() => { emit('frame_timeout'); finish(new Error(event)); }, ms); };
      function onMsg(ev) {
        const d = ev.data;
        if (!frame || ev.source !== frame.contentWindow || !d || d.source !== 'exec-motion3d-realm') return;
        if (d.type === 'boot' && phase === 'boot') { phase = 'init'; arm(INIT_TIMEOUT_MS, 'realm_init_timeout'); send({ type: 'init', epoch: myEpoch, fps }); return; }
        if (d.token !== token) return;
        if (d.type === 'init-ok' && d.epoch === myEpoch) { ready = true; finish(null); }
        else if (d.type === 'init-error' && d.epoch === myEpoch) { emit(d.event || 'gpu_unavailable'); finish(new Error(d.event || 'realm_init_error')); }
      }
      initWaiter = { reject: (e) => finish(e) };
      arm(BOOT_TIMEOUT_MS, 'realm_boot_timeout');
      win.addEventListener('message', onMsg);
      frame.src = realmUrl;
      shadow.appendChild(frame); (doc.body || doc.documentElement).appendChild(mount);
    }).catch((err) => {
      if (myEpoch === epoch) { removeMount(); if (initPromise === promise) initPromise = null; }
      throw err;
    });
    initPromise = promise;
    return promise;
  }

  function onRender(ev) {
    const d = ev.data;
    if (!fromRealm(ev, d) || d.epoch !== epoch) return;
    if (d.type === 'telemetry' && d.event) { emit(d.event); return; }
    if (!pending || d.seq !== pending.seq) return;
    if (Array.isArray(d.resident)) { mirror.clear(); for (const [id, rev] of d.resident) mirror.set(id, rev); }
    const p = pending; pending = null; timers.clear(p.timer);
    if (d.type === 'frame' && d.frame === p.frame) p.resolve({ bitmaps: d.bitmaps || [] });
    else if (d.type === 'frame-error') { if (d.event && d.event !== 'need_assets') emit(d.event); p.resolve({ error: d.event || 'frame_error' }); }
  }
  win.addEventListener('message', onRender);

  async function payloadFor(clip) {
    const urls = clip.assetUrls || {}, resolvedAssets = {}, assets = [], seen = new Set(), xfer = [];
    for (const key of Object.keys(urls)) {
      const url = urls[key]; if (!url) continue;
      resolvedAssets[key] = url;
      if (seen.has(url)) continue;
      seen.add(url);
      const bytes = await fetchBytes(url);
      assets.push({ id: url, mime: mimeFor(url), bytes }); xfer.push(bytes);
    }
    let peaks = null;
    const a = clip.audio;
    if (a && !a.missing && a.peaksUrl) {
      try { peaks = await fetchBytes(a.peaksUrl); xfer.push(peaks); } catch (err) { if (a.required) throw err; }
    }
    return { clipSpec: { ...clip, resolvedAssets }, assets, peaks, xfer };
  }

  function once(frameNo, tSec, requests, building) {
    const mySeq = ++seq, rawXfer = [], wire = requests.map((r) => { rawXfer.push(...(r.xfer || [])); return r.wire; });
    const xfer = [...new Set(rawXfer)];
    return new Promise((resolve, reject) => {
      const timer = timers.set(() => { if (pending && pending.seq === mySeq) pending = null; emit('frame_timeout'); reject(new Error('frame_timeout')); }, frameTimeoutMs + (building ? BUILD_TIMEOUT_MS : 0));
      pending = { seq: mySeq, frame: frameNo, timer, resolve, reject };
      send({ type: 'render', epoch, seq: mySeq, frame: frameNo, timeSec: tSec, requests: wire }, xfer);
    });
  }

  /** Renders one frame; a realm that lost clips (eviction, context loss) is refilled once with only what it needs. */
  async function render(frameNo, tSec, reqs) {
    await ensureInit();
    const myEpoch = epoch;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const prepared = [];
      for (const r of reqs) {
        const need = mirror.get(r.clip.compId) !== r.clip.revision, extra = need ? await payloadFor(r.clip) : null;
        if (myEpoch !== epoch) throw new Error('stale_epoch');
        prepared.push({ xfer: extra ? extra.xfer : [], wire: { compId: r.clip.compId, revision: r.clip.revision, width: r.width, height: r.height, ...(extra ? { clip: extra.clipSpec, assets: extra.assets, peaks: extra.peaks } : {}) } });
      }
      const res = await once(frameNo, tSec, prepared, prepared.some((p) => p.wire.clip));
      if (!res.error) return res.bitmaps;
      if (res.error !== 'need_assets' && res.error !== 'context_loss') throw new Error(res.error);
    }
    throw new Error('frame_error');
  }

  /** Disposes the realm: asks it to free GPU state, waits a bounded time for the ack, then removes the iframe. */
  async function teardown() {
    const prev = epoch;
    epoch += 1; initPromise = null;
    if (initWaiter) initWaiter.reject(new Error('disposed'));
    if (pending) { timers.clear(pending.timer); const p = pending; pending = null; p.reject(new Error('disposed')); }
    if (!frame) return;
    const gone = frame, goneMount = mount, tok = token;
    mount = null; frame = null; ready = false; mirror.clear();
    await new Promise((resolve) => {
      let timer = null;
      const done = () => { timers.clear(timer); win.removeEventListener('message', onAck); resolve(); };
      function onAck(ev) { const d = ev.data; if (ev.source === gone.contentWindow && d && d.source === 'exec-motion3d-realm' && d.token === tok && d.type === 'disposed') done(); }
      timer = timers.set(done, DISPOSE_ACK_MS);
      win.addEventListener('message', onAck);
      try { gone.contentWindow.postMessage({ source: 'exec-motion3d-host', token: tok, type: 'dispose', epoch: prev }, '*'); } catch { done(); }
    });
    try { goneMount.remove(); } catch { /* already detached */ }
  }

  return { ensureInit, render, teardown, get ready() { return ready; }, get hasRealm() { return frame !== null; }, get epoch() { return epoch; } };
}

export function mimeFor(url) {
  const clean = String(url || '').split('?')[0].toLowerCase();
  if (clean.endsWith('.glb')) return 'model/gltf-binary';
  if (clean.endsWith('.jpg') || clean.endsWith('.jpeg')) return 'image/jpeg';
  return clean.endsWith('.webp') ? 'image/webp' : 'image/png';
}
