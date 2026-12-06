import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
// @ts-expect-error plain JS module bundled into the optional component
import { mountBridgeOnDocument } from '../../scripts/motion3d-bridge/bridge.js';
// @ts-expect-error plain JS module bundled into the optional component
import { buildProductOrbitGlb } from '../../scripts/motion3d-glb-fixture.mjs';
// @ts-expect-error plain JS module bundled into the optional component
import { buildPresetsManifest } from '../../scripts/motion3d-presets.mjs';
// @ts-expect-error plain JS module bundled into the optional component
import { bootRealm } from '../../scripts/motion3d-runtime/entry.js';
import {
  buildTimelinePlan, canonicalizeScene3D, compile, MOTION3D_EXT, type MediaClip, type MotionClip, type Scene3D, type Timeline,
} from '../../src/index.js';

const PROJECT_ID = 'cp_2976600f-792a-4245-89ce-05b36a694839';
const H_HTML_INTRO = '890754f33edc505a73039272f171cb7a28ac377f';
const H_ORBIT_3D = '20ee3c58f5bd361a6453d3825efcf142cc14f513';
const H_CARDS_3D = 'f5c90f482ee7acc42928d42cb882bc40a7b7e5b1';
const H_GLB = '8cfe5eb4da89aa7ab03f49de702c2bf22b4f6d13';
const H_WAV = '8ada58e6ed252022bcb38832f17f2fd088e0a966';

function createGate() {
  let done = false, notify: (() => void) | null = null;
  return {
    open() { done = true; if (notify) { const fn = notify; notify = null; fn(); } },
    wait(): Promise<void> { return done ? Promise.resolve() : new Promise<void>((r) => { notify = r; }); },
  };
}

function assertWryCompatibleSchemeUri(url: string): void {
  if (url.includes('#')) throw new Error(`wry_404_invalid_uri_char_fragment: ${url}`);
  assert.match(url, /^exec-studio:\/\/cp_[0-9a-f-]+\//u);
}

test('player preview compile -> motion3d-host-bridge -> wry exec-studio:// -> motion3d-realm renders concurrent 3D clips at 00:04:23 and releases cleanly', async () => {
  const presets = buildPresetsManifest().presets as Array<{ id: string; scene: Scene3D }>;
  const orbitPreset = presets.find((p) => p.id === 'product-orbit')!.scene;
  const cardsPreset = presets.find((p) => p.id === 'cards-in-depth')!.scene;
  const orbitScene: Scene3D = {
    ...orbitPreset,
    durationMs: 8000,
    audioBinding: {
      clipId: 'aud_music', mode: 'amplitude', required: false, analyzerVersion: 'peaks-v1',
      smoothingFrames: 2, gain: 1.2, targetKind: 'material', targetId: orbitPreset.materials[0]!.id,
      property: 'emissiveIntensity', min: 0.2, max: 1.4,
    },
  };
  const orbitJson = canonicalizeScene3D(orbitScene);
  const cardsJson = canonicalizeScene3D(cardsPreset);
  const glbBytes = buildProductOrbitGlb() as Buffer;
  const peaksBytes = Uint8Array.from({ length: 750 }, (_, i) => ((i % 10) + 2) * 20);

  const tracks: Timeline['tracks'] = [
    { id: 'm_main', kind: 'motion', name: 'Motion', order: 0, muted: false, locked: false, gainDb: 0 },
    { id: 'a_music', kind: 'music', name: 'Music', order: 1, muted: false, locked: false, gainDb: 0 },
    { id: 'm_overlay', kind: 'motion', name: 'Motion 2', order: 2, muted: false, locked: false, gainDb: 0 },
  ];
  const clips: Timeline['clips'] = [
    {
      id: 'intro_2d', track: 'm_main', type: 'motion', start: 0, dur: 90, blockId: null,
      source: { hash: H_HTML_INTRO, ext: 'html', bytes: 64 }, revision: 1, params: {}, paramDefs: [], assets: {}, scope: 'full',
    } satisfies MotionClip,
    {
      id: 'eqGzXnXRadgN', track: 'm_main', type: 'motion', start: 90, dur: 240, blockId: null,
      source: { hash: H_ORBIT_3D, ext: MOTION3D_EXT, bytes: orbitJson.length }, revision: 4,
      params: {}, paramDefs: [], assets: { device: { hash: H_GLB, ext: 'glb', bytes: glbBytes.byteLength } },
      scope: 'full', sourceDurationMs: 8000,
    } satisfies MotionClip,
    {
      id: 'aud_music', track: 'a_music', type: 'media', mediaKind: 'audio', start: 0, dur: 450,
      src: { hash: H_WAV, ext: 'wav', durationMs: 15000, hasAudio: true }, inMs: 0, speed: 1, gain: 1,
      fadeInF: 0, fadeOutF: 30, fit: 'cover', muteSource: false,
    } satisfies MediaClip,
    {
      id: '2pgf1mNt-RFq', track: 'm_overlay', type: 'motion', start: 127, dur: 135, blockId: null,
      source: { hash: H_CARDS_3D, ext: MOTION3D_EXT, bytes: cardsJson.length }, revision: 1,
      params: {}, paramDefs: [], assets: {}, scope: 'full', sourceDurationMs: 4500,
    } satisfies MotionClip,
  ];
  const plan = buildTimelinePlan({ settings: { width: 1920, height: 1080, fps: 30 }, tracks, clips });
  const bridgeUrl = `exec-studio://${PROJECT_ID}/runtime/motion3d-v1/motion3d-host-bridge.js`;
  const compiled = compile(plan, {
    mode: 'preview', target: 'player',
    motionFragments: { [H_HTML_INTRO]: '<div class="intro">Meet Spatial</div>', [H_ORBIT_3D]: orbitJson, [H_CARDS_3D]: cardsJson },
    resolveMedia: (src) => `exec-studio://${PROJECT_ID}/${src.ext === 'glb' ? `model/${src.hash}.glb` : `${src.hash}.${src.ext}`}`,
    resolvePeaks: (src) => `exec-studio://${PROJECT_ID}/derived/${src.hash}/peaks-v1.bin`,
    resolveVendor: (name) => (name === 'motion3d-bridge' ? bridgeUrl : `/studio/video/${name}.js`),
  });
  assert.equal(compiled.needsMotion3d, true);

  const specMatch = /<script type="application\/json" id="exec-motion3d-spec">([\s\S]*?)<\/script>/u.exec(compiled.html);
  assert.ok(specMatch?.[1]);

  const renderedGate = createGate();
  const releasedGate = createGate();
  const contextAttrsSeen: Array<Record<string, unknown>> = [];
  const copiedToScratch: unknown[] = [];
  let bitmapFromWebglCanvas = 0;
  const drawnSlots = new Map<string, { w: number; h: number; draws: number }>();
  const slotCanvases = new Map<string, { width: number; height: number; getContext: (k: string) => unknown }>();

  for (const compId of ['m_eqGzXnXRadgN', 'm_2pgf1mNt-RFq']) {
    let wVal = 1920;
    let hVal = 1080;
    const slot = {
      get width() { return wVal; },
      set width(v: number) {
        wVal = v;
        if (drawnSlots.size === 2 && [...slotCanvases.values()].every((s) => s.width === 0)) releasedGate.open();
      },
      get height() { return hVal; },
      set height(v: number) { hVal = v; },
      getContext: (kind: string) => (kind === '2d' ? {
        clearRect: () => {},
        drawImage: (_bmp: unknown, _x: number, _y: number, w: number, h: number) => {
          const prev = drawnSlots.get(compId)?.draws ?? 0;
          drawnSlots.set(compId, { w, h, draws: prev + 1 });
          if (drawnSlots.has('m_eqGzXnXRadgN') && drawnSlots.has('m_2pgf1mNt-RFq')) renderedGate.open();
        },
      } : null),
    };
    slotCanvases.set(`${compId}--canvas`, slot);
  }

  let bodyParsed = false;
  const hostElements = new Map<string, unknown>([
    ['root', { clientHeight: 540 }],
    ['exec-motion3d-spec', { textContent: specMatch[1] }],
    ['m_eqGzXnXRadgN', { getAttribute: (n: string) => (n === 'data-width' ? '1920' : n === 'data-height' ? '1080' : null) }],
    ['m_2pgf1mNt-RFq', { getAttribute: (n: string) => (n === 'data-width' ? '1920' : n === 'data-height' ? '1080' : null) }],
    ...slotCanvases.entries(),
  ]);

  const playerListeners = new Map<string, Set<(ev: unknown) => void>>();
  const telemetryEvents: string[] = [];
  const mountedRealmUrls: string[] = [];

  const parentWin = {
    postMessage: (payload: { event?: string }) => {
      if (payload?.event) telemetryEvents.push(payload.event);
      if (payload?.event === 'frame_timeout') renderedGate.open();
    },
  };
  const addPlayerListener = (type: string, fn: (ev: unknown) => void) => {
    if (!playerListeners.has(type)) playerListeners.set(type, new Set());
    playerListeners.get(type)!.add(fn);
  };
  const playerWin = {
    parent: parentWin,
    devicePixelRatio: 1,
    __timelines: {},
    addEventListener: addPlayerListener,
    removeEventListener: (type: string, fn: (ev: unknown) => void) => { playerListeners.get(type)?.delete(fn); },
  };
  const dispatchToPlayer = (ev: { source: unknown; data: unknown }) => {
    for (const fn of [...(playerListeners.get('message') ?? [])]) fn(ev);
  };

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    assertWryCompatibleSchemeUri(url);
    if (url.endsWith('.glb')) return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array(glbBytes).buffer };
    if (url.endsWith('peaks-v1.bin')) return { ok: true, status: 200, arrayBuffer: async () => peaksBytes.slice().buffer };
    return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
  }) as unknown as typeof fetch;

  const playerDoc: {
    hidden: boolean;
    readyState: string;
    currentScript: { src: string } | null;
    body: { appendChild: () => void };
    getElementById: (id: string) => unknown;
    addEventListener: typeof addPlayerListener;
    createElement: (tag: string) => unknown;
  } = {
    hidden: false,
    readyState: 'loading',
    currentScript: { src: bridgeUrl },
    body: { appendChild: () => {} },
    getElementById: (id: string) => (bodyParsed ? (hostElements.get(id) ?? null) : null),
    addEventListener: addPlayerListener,
    createElement: (tag: string) => {
      if (tag === 'div') {
        return { style: {}, attachShadow: () => ({ appendChild: () => {} }), remove: () => {} };
      }
      const realmListeners = new Map<string, Set<(ev: unknown) => void>>();
      let realmSrc = '';
      const realmWin: Record<string, unknown> = {
        parent: { postMessage: (msg: unknown) => queueMicrotask(() => dispatchToPlayer({ source: realmWin, data: msg })) },
        addEventListener: (type: string, fn: (ev: unknown) => void) => {
          if (!realmListeners.has(type)) realmListeners.set(type, new Set());
          realmListeners.get(type)!.add(fn);
        },
        removeEventListener: (type: string, fn: (ev: unknown) => void) => { realmListeners.get(type)?.delete(fn); },
        postMessage: (msg: unknown) => {
          queueMicrotask(() => {
            for (const fn of [...(realmListeners.get('message') ?? [])]) fn({ source: realmWin.parent, data: msg });
          });
        },
      };
      const realmDoc = {
        getElementById: () => null,
        body: { appendChild: () => {}, removeChild: () => {} },
        createElement: () => ({
          width: 1, height: 1, parentNode: null as unknown, used2d: false,
          addEventListener: () => {},
          getContext(this: { used2d: boolean }, kind: string, attrs: Record<string, unknown>) {
            if (kind === '2d') { this.used2d = true; return { clearRect: () => {}, drawImage: (src: unknown) => { copiedToScratch.push(src); } }; }
            if (kind !== 'webgl2') return null;
            contextAttrsSeen.push(attrs);
            return { isContextLost: () => false };
          },
        }),
      };
      const frame = { style: {}, tabIndex: 0, contentWindow: realmWin, setAttribute: () => {} };
      Object.defineProperty(frame, 'src', {
        get: () => realmSrc,
        set: (url: string) => {
          realmSrc = url;
          mountedRealmUrls.push(url);
          assertWryCompatibleSchemeUri(url);
          queueMicrotask(() => {
            bootRealm({
              win: realmWin,
              doc: realmDoc,
              createImageBitmap: async (src: { width?: number; height?: number; used2d?: boolean }) => {
                // The bitmap must come from the 2D copy, never from the WebGL canvas itself (see snapshotGl in entry.js).
                if (src.used2d === false) bitmapFromWebglCanvas += 1;
                return { width: src.width || 64, height: src.height || 64, close() {} };
              },
              parseModel: async (bytes: ArrayBuffer) => {
                assert.equal(bytes.byteLength, glbBytes.byteLength);
                const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: '#ffffff' }));
                const scene = new THREE.Group();
                scene.add(mesh);
                return { scene, animations: [] };
              },
              makeRenderer: (glCanvas: { width: number; height: number }) => ({
                outputColorSpace: THREE.SRGBColorSpace,
                toneMapping: THREE.ACESFilmicToneMapping,
                toneMappingExposure: 1,
                getContext: () => ({ isContextLost: () => false }),
                setClearColor: () => {},
                setSize: (w: number, h: number) => { glCanvas.width = w; glCanvas.height = h; },
                render: (sc: THREE.Scene, cam: THREE.Camera) => { sc.updateMatrixWorld(true); cam.updateMatrixWorld(true); },
                dispose: () => {},
                forceContextLoss: () => {},
              }),
            });
          });
        },
      });
      return frame;
    },
  };

  try {
    // Simulate exact srcdoc parse order: <script src="motion3d-host-bridge.js"> runs in <head>
    // while readyState === 'loading' and <body> (#exec-motion3d-spec) is not parsed yet; then
    // document.currentScript resets to null before DOMContentLoaded fires.
    mountBridgeOnDocument(playerWin, playerDoc);
    playerDoc.currentScript = null;
    bodyParsed = true;
    playerDoc.readyState = 'interactive';
    for (const fn of [...(playerListeners.get('DOMContentLoaded') ?? [])]) fn({});

    dispatchToPlayer({ source: parentWin, data: { source: 'exec-player', action: 'sync-window', timeSeconds: 143 / 30 } });
    await renderedGate.wait();

    assert.equal(mountedRealmUrls.length, 1);
    assert.equal(mountedRealmUrls[0], `exec-studio://${PROJECT_ID}/runtime/motion3d-v1/motion3d-realm.html`);
    assert.equal(contextAttrsSeen[0]?.preserveDrawingBuffer, true, 'WebKit offscreen multi-clip readback requires preserveDrawingBuffer: true');
    assert.ok((drawnSlots.get('m_eqGzXnXRadgN')?.draws ?? 0) >= 1, 'Device Orbit 3D rendered into slot canvas');
    assert.ok((drawnSlots.get('m_2pgf1mNt-RFq')?.draws ?? 0) >= 1, 'Cards in depth rendered into slot canvas');
    assert.equal(telemetryEvents.includes('frame_timeout'), false);
    assert.ok(copiedToScratch.length >= 2, 'each frame is copied onto a 2D canvas before its bitmap is taken');
    assert.equal(bitmapFromWebglCanvas, 0, 'a bitmap is never taken from the WebGL canvas directly');

    // Untrusted window spoofed message is ignored
    dispatchToPlayer({ source: {}, data: { source: 'exec-player', action: 'release-decoders' } });
    assert.ok((slotCanvases.get('m_eqGzXnXRadgN--canvas')?.width ?? 0) > 0);

    // Real release-decoders shrinks slots to 0x0 and tears down the realm
    dispatchToPlayer({ source: parentWin, data: { source: 'exec-player', action: 'release-decoders' } });
    await releasedGate.wait();
    assert.equal(slotCanvases.get('m_eqGzXnXRadgN--canvas')?.width, 0);
    assert.equal(slotCanvases.get('m_2pgf1mNt-RFq--canvas')?.width, 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});
