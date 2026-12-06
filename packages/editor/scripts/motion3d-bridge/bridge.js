import { snapFrame } from '../../src/scene3d/sampler.ts';
import { MAX_CONCURRENT_3D_CLIPS } from '../../src/scene3d/types.ts';
import { capDims } from '../motion3d-runtime/dims.js';
import { createRealmClient } from './realm-client.js';

const HIDDEN_TEARDOWN_MS = 5000;
const CLOSED_EVENTS = { gpu_unavailable: 1, resource_limit: 1, context_loss: 1, frame_timeout: 1, refused: 1, scrub: 1 };

const TOP_SCRIPT_SRC = typeof document !== 'undefined' && document.currentScript && document.currentScript.src
  ? String(document.currentScript.src)
  : '';

export function resolveBridgeScriptSrc(doc, captured = TOP_SCRIPT_SRC) {
  if (doc && doc.currentScript && doc.currentScript.src) return String(doc.currentScript.src);
  if (captured) return String(captured);
  if (doc && typeof doc.querySelector === 'function') {
    const tag = doc.querySelector('script[src*="motion3d-host-bridge"]');
    const attr = tag && (typeof tag.getAttribute === 'function' ? tag.getAttribute('src') : tag.src);
    if (attr) return String(attr);
  }
  return '';
}

export function bootBridge(win, doc, capturedScriptSrc = '') {
  const specEl = doc.getElementById('exec-motion3d-spec');
  if (!specEl) return;
  let spec = null;
  try { spec = JSON.parse(specEl.textContent || ''); } catch { return; }
  if (!spec || spec.abi !== 'motion3d-v1' || !Array.isArray(spec.clips) || spec.clips.length === 0) return;

  const isCapture = spec.target === 'capture' || spec.mode === 'export', fps = spec.fps > 0 ? spec.fps : 30;
  const scriptSrc = resolveBridgeScriptSrc(doc, capturedScriptSrc), slash = scriptSrc.lastIndexOf('/');
  const realmUrl = spec.realmUrl && String(spec.realmUrl).trim() ? String(spec.realmUrl).trim() : slash !== -1 ? `${scriptSrc.slice(0, slash + 1)}motion3d-realm.html` : 'vendor/motion3d-realm.html';
  let hiddenTimer = null, committedTimeSec = null, committedVisKey = '', inFlight = false, queuedTimeSec = null, lastTimeSec = 0, rollingScrubMs = 12, initDone = false;
  function emit(event, scrubMs) {
    if (!CLOSED_EVENTS[event] || isCapture || !win.parent || win.parent === win || typeof win.parent.postMessage !== 'function') return;
    const payload = { source: 'exec-motion3d-telemetry', protocolVersion: 1, event };
    if (typeof scrubMs === 'number' && Number.isFinite(scrubMs)) payload.scrubMs = Math.round(scrubMs * 100) / 100;
    try { win.parent.postMessage(payload, '*'); } catch { /* parent gone */ }
  }
  const client = createRealmClient({
    win, doc, realmUrl, fps, emit, frameTimeoutMs: isCapture ? 5000 : 1500,
    fetchBytes: (url) => globalThis.fetch(url).then((r) => { if (!r.ok) throw new Error(`fetch_${r.status}`); return r.arrayBuffer(); }),
  });
  const preflight = () => {
    for (const c of spec.clips) if (c.audio && c.audio.required && (c.audio.missing || !c.audio.peaksUrl)) { emit('refused'); throw new Error('motion3d_audio_required'); }
  };
  const initRealm = () => { preflight(); return client.ensureInit().then(() => { initDone = true; }, (err) => { if (isCapture) win.__hfStartupError = String((err && err.message) || 'motion3d_init_failed'); throw err; }); };
  const slotOf = (c) => doc.getElementById(`${c.compId}--canvas`);
  const baseSize = (c) => { const host = doc.getElementById(c.compId); return { w: Number(host && host.getAttribute('data-width')) || spec.width || 1920, h: Number(host && host.getAttribute('data-height')) || spec.height || 1080 }; };
  const resizeSlot = (cv, w, h) => { if (cv.width !== w) cv.width = w; if (cv.height !== h) cv.height = h; };

  function activeClipsAt(tSec) {
    const frame = snapFrame(tSec, fps);
    let active = spec.clips.filter((c) => {
      if (!c.scene || frame < c.startF - 1e-6 || frame >= c.startF + c.durF - 1e-6) return false;
      const host = doc.getElementById(c.compId);
      return host && host.getAttribute('data-exec-hidden') !== '1';
    });
    if (active.length > MAX_CONCURRENT_3D_CLIPS) { emit('resource_limit'); active = active.slice(active.length - MAX_CONCURRENT_3D_CLIPS); }
    return { frame, active, visKey: active.map((c) => `${c.compId}:${c.revision}`).join('|') };
  }
  function releaseInactiveSlots(activeIds) {
    for (const c of spec.clips) { const cv = !activeIds.has(c.compId) && slotOf(c); if (cv && (cv.width !== 0 || cv.height !== 0)) { resizeSlot(cv, 0, 0); } }
  }

  async function renderExactFrame(tSec, previewScale) {
    const info = activeClipsAt(tSec);
    if (isCapture && committedTimeSec === tSec && committedVisKey === info.visKey) return;
    const activeIds = new Set(info.active.map((c) => c.compId));
    if (info.active.length === 0) { releaseInactiveSlots(activeIds); committedTimeSec = tSec; committedVisKey = info.visKey; return; }
    preflight();
    const reqs = info.active.map((c) => { const b = baseSize(c), s = isCapture ? 1 : previewScale; return { clip: c, ...capDims(Math.max(64, b.w * s), Math.max(36, b.h * s)) }; });
    const bitmaps = await client.render(info.frame, tSec, reqs);
    releaseInactiveSlots(activeIds);
    const expectedRev = new Map(spec.clips.map((c) => [c.compId, c.revision]));
    for (const item of bitmaps) {
      try {
        const req = reqs.find((r) => r.clip.compId === item.compId), cv = slotOf({ compId: item.compId });
        if (!req || expectedRev.get(item.compId) !== item.revision || !cv) continue;
        resizeSlot(cv, req.width, req.height);
        const ctx2 = cv.getContext('2d');
        if (ctx2) { ctx2.clearRect(0, 0, cv.width, cv.height); ctx2.drawImage(item.bitmap, 0, 0, cv.width, cv.height); if (isCapture) ctx2.getImageData(0, 0, 1, 1); }
      } finally { if (item && item.bitmap && typeof item.bitmap.close === 'function') item.bitmap.close(); }
    }
    committedTimeSec = tSec; committedVisKey = info.visKey;
  }
  function resetCommit() { committedTimeSec = null; committedVisKey = ''; initDone = false; }
  async function teardown() {
    if (hiddenTimer !== null) { clearTimeout(hiddenTimer); hiddenTimer = null; }
    resetCommit();
    await client.teardown();
    releaseInactiveSlots(new Set());
  }

  if (isCapture) {
    let hfReady = win.__renderReady === true, hfPlayerReady = win.__playerReady === true;
    Object.defineProperty(win, '__renderReady', { configurable: true, enumerable: true, get: () => initDone && (hfReady || !win.__hf), set: (v) => { hfReady = Boolean(v); } });
    Object.defineProperty(win, '__playerReady', { configurable: true, enumerable: true, get: () => initDone && hfPlayerReady, set: (v) => { hfPlayerReady = Boolean(v); } });
    const wrapPlayer = (p) => {
      if (!p || p.__execMotion3DWrapped) return p;
      const origRenderSeek = typeof p.renderSeek === 'function' ? p.renderSeek.bind(p) : null, origSeek = typeof p.seek === 'function' ? p.seek.bind(p) : null;
      const seekFn = async (tSec) => { if (origRenderSeek) origRenderSeek(tSec); else if (origSeek) await Promise.resolve(origSeek(tSec)); await renderExactFrame(Number(tSec) || 0, 1); };
      try { p.__execMotion3DWrapped = true; p.renderSeek = undefined; p.seek = seekFn; return p; }
      catch { return Object.create(p, { __execMotion3DWrapped: { value: true }, renderSeek: { value: undefined, enumerable: true }, seek: { value: seekFn, enumerable: true } }); }
    };
    let curPlayer = wrapPlayer(win.__player);
    Object.defineProperty(win, '__player', { configurable: true, enumerable: true, get: () => curPlayer, set: (p) => { curPlayer = wrapPlayer(p); } });
    initRealm().catch(() => {});
    return;
  }

  function computePreviewScale() {
    const dpr = Math.min(1.5, Math.max(0.5, win.devicePixelRatio || 1)), baseH = spec.height || 1080, rootEl = doc.getElementById('root');
    const cssH = rootEl && rootEl.clientHeight > 0 ? rootEl.clientHeight : baseH;
    return Math.min(1, Math.max(0.25, Math.min(baseH, Math.round(cssH * dpr), rollingScrubMs > 24 ? 720 : baseH) / Math.max(1, baseH)));
  }
  function schedulePreview(tSec) {
    if (doc.hidden) return;
    lastTimeSec = Math.max(0, Number(tSec) || 0); queuedTimeSec = lastTimeSec;
    if (inFlight) return;
    inFlight = true;
    (async () => {
      try {
        while (queuedTimeSec !== null && !doc.hidden) {
          const nextT = queuedTimeSec, t0 = performance.now();
          queuedTimeSec = null;
          try { await renderExactFrame(nextT, computePreviewScale()); const dt = performance.now() - t0; rollingScrubMs = rollingScrubMs * 0.7 + dt * 0.3; emit('scrub', dt); } catch { /* frame dropped; next tick retries */ }
        }
      } finally { inFlight = false; }
    })();
  }
  const hookedTls = new WeakSet();
  function hookTimelines() {
    const tls = win.__timelines;
    if (!tls) return;
    const hook = (tl, getT) => {
      if (!tl || hookedTls.has(tl) || typeof tl.eventCallback !== 'function') return;
      hookedTls.add(tl);
      const prev = tl.eventCallback('onUpdate');
      tl.eventCallback('onUpdate', function () { if (typeof prev === 'function') prev.apply(this, arguments); schedulePreview(getT()); });
    };
    if (tls.main) hook(tls.main, () => (typeof tls.main.time === 'function' ? tls.main.time() : 0));
    for (const c of spec.clips) hook(tls[c.compId], () => (tls.main && typeof tls.main.time === 'function' ? tls.main.time() : c.startF / fps + (typeof tls[c.compId].time === 'function' ? tls[c.compId].time() : 0)));
  }
  win.addEventListener('message', (ev) => {
    const d = ev.data;
    if (!d || (ev.source !== win.parent && ev.source !== win)) return;
    if (d.source === 'exec-player') { if (d.action === 'sync-window') { hookTimelines(); schedulePreview(d.timeSeconds); } else if (d.action === 'release-decoders') teardown(); }
    else if (d.source === 'hf-parent' && d.type === 'control') {
      hookTimelines();
      if (typeof d.time === 'number' || typeof d.timeSeconds === 'number') schedulePreview(d.time !== undefined ? d.time : d.timeSeconds);
      else if (win.__player && typeof win.__player.getTime === 'function') schedulePreview(win.__player.getTime());
    }
  });
  doc.addEventListener('visibilitychange', () => {
    if (doc.hidden) { if (hiddenTimer === null) hiddenTimer = setTimeout(() => { hiddenTimer = null; if (doc.hidden) teardown(); }, HIDDEN_TEARDOWN_MS); }
    else { if (hiddenTimer !== null) { clearTimeout(hiddenTimer); hiddenTimer = null; } if (!client.hasRealm) schedulePreview(lastTimeSec); }
  });
  win.addEventListener('pagehide', () => { client.teardown(); });
  setTimeout(() => { hookTimelines(); schedulePreview(0); }, 0);
}

export function mountBridgeOnDocument(win, doc) {
  if (!win || !doc) return;
  const capturedSrc = resolveBridgeScriptSrc(doc);
  if (doc.getElementById('exec-motion3d-spec')) bootBridge(win, doc, capturedSrc);
  else if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', () => bootBridge(win, doc, capturedSrc), { capture: true, once: true });
}

if (typeof window !== 'undefined' && window.document) {
  mountBridgeOnDocument(window, window.document);
}
