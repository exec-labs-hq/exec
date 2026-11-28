import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyScene3DPatch, buildTimelinePlan, canonicalizeScene3D, compile, CompileError,
  computeClipSourceTimeMs, eulerXYZDegToQuat, evaluateScene3DAtTime, MOTION3D_EXT,
  MOTION3D_RENDERER_ABI, planExport, sampleAudioAmplitudeAtFrame, SCENE3D_SCHEMA_VERSION,
  slerpQuat, validate, validateScene3D, type CompileOptions, type CompiledMotion3DSpec,
  type Fps, type MediaClip, type MotionClip, type Scene3D, type Timeline,
} from '../../src/index.js';

const HASH_HTML = '1'.repeat(40);
const HASH_3D_A = '2'.repeat(40);
const HASH_3D_B = '3'.repeat(40);
const HASH_GLB_A = '4'.repeat(40);
const HASH_GLB_B = '5'.repeat(40);
const HASH_AUD = '6'.repeat(40);

function makeSamplerScene(): Scene3D {
  return {
    version: SCENE3D_SCHEMA_VERSION,
    rendererAbi: MOTION3D_RENDERER_ABI,
    durationMs: 2000,
    seed: 9,
    environment: { background: '#0b0d12', exposure: 1, toneMapping: 'aces' },
    camera: { kind: 'perspective', fovDeg: 50, near: 0.1, far: 200, position: [0, 1, 5], target: [0, 0, 0] },
    lights: [{ id: 'lgt_key', name: 'Key', kind: 'directional', color: '#ffffff', intensity: 1.5, position: [2, 4, 3] }],
    materials: [{ id: 'mat_box', name: 'Surface', preset: 'standard', color: '#3b82f6', opacity: 1, roughness: 0.4, metalness: 0.2 }],
    nodes: [
      { id: 'node_hero', name: 'Hero', position: [0, 0, 0], rotation: [0, -170, 0], scale: [1, 1, 1], materialId: 'mat_box', kind: 'primitive', shape: 'box' },
      { id: 'node_glb', name: 'Rig', position: [1, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], kind: 'glb', modelAssetKey: 'mdl_hero', clipIndex: 0, clipMode: 'pingpong', clipSpeed: 1 },
    ],
    channels: [
      {
        id: 'ch_rot', targetKind: 'node', targetId: 'node_hero', property: 'rotation',
        keyframes: [{ at: 0, ease: 'linear', value: [0, -170, 0] }, { at: 10_000, ease: 'linear', value: [0, 170, 0] }],
      },
      {
        id: 'ch_pos', targetKind: 'node', targetId: 'node_hero', property: 'position',
        keyframes: [{ at: 0, ease: 'ease-in-out', value: [-2, 0, 0] }, { at: 10_000, ease: 'ease-in-out', value: [2, 1, 0] }],
      },
    ],
    paramBindings: [{ paramKey: 'accent', targetKind: 'material', targetId: 'mat_box', property: 'color' }],
    audioBinding: {
      clipId: 'aud_1', mode: 'amplitude', required: false, analyzerVersion: 'peaks-v1',
      smoothingFrames: 1, gain: 1, targetKind: 'node', targetId: 'node_hero', property: 'scaleUniform', min: 1, max: 2,
    },
  };
}

function make3DClip(overrides: Partial<MotionClip> = {}): MotionClip {
  return {
    id: 'mot_3d', track: 'trk_m2', type: 'motion', start: 0, dur: 60, blockId: null,
    source: { hash: HASH_3D_A, ext: MOTION3D_EXT, bytes: 1024 }, revision: 1,
    params: { accent: '#3b82f6' },
    paramDefs: [{ key: 'accent', type: 'color', label: 'Accent', default: '#ffffff' }],
    assets: { mdl_hero: { hash: HASH_GLB_A, ext: 'glb', bytes: 2048 } },
    scope: 'overlay', inMs: 0, sourceDurationMs: 2000,
    ...overrides,
  };
}

function makeCompileOpts(sceneJson: string, overrides: Partial<CompileOptions> = {}): CompileOptions {
  const target = overrides.target ?? 'player';
  return {
    mode: 'preview',
    target,
    motionFragments: { [HASH_HTML]: '<div class="badge">2D</div>', [HASH_3D_A]: sceneJson },
    resolveMedia: (src) => (target === 'capture' ? `execmedia://asset/${src.hash}.${src.ext}` : `exec-studio://proj/media/${src.hash}.${src.ext}`),
    resolvePeaks: (src) => `exec-studio://proj/derived/${src.hash}/peaks-v1.bin`,
    resolveVendor: (name) => {
      if (name === 'hf-runtime') return '/vendor/hf-runtime.js';
      if (name === 'gsap') return '/vendor/gsap.js';
      if (name === 'motion3d-bridge') return target === 'capture' ? 'vendor/motion3d-host-bridge.js' : 'exec-studio://proj/runtime/motion3d-v1/motion3d-host-bridge.js';
      return '';
    },
    ...overrides,
  };
}

test('computeClipSourceTimeMs & evaluateScene3DAtTime preserve A -> B -> A bit-identity, fractional inMs splits, and 24/25/30/60 fps', () => {
  const scene = makeSamplerScene();
  const snapshotBefore = canonicalizeScene3D(scene);
  const stateA0 = evaluateScene3DAtTime(scene, { sourceTimeMs: 425, params: { accent: '#22c55e' }, audioAmplitude: 0.35 });

  for (let ms = 0; ms <= 2000; ms += 125) evaluateScene3DAtTime(scene, { sourceTimeMs: ms });
  for (let ms = 2000; ms >= 0; ms -= 125) evaluateScene3DAtTime(scene, { sourceTimeMs: ms });
  for (const jump of [1999.5, 0, 1333.333, 425, 1875, 12.5]) evaluateScene3DAtTime(scene, { sourceTimeMs: jump, audioAmplitude: 0.9 });

  const stateA1 = evaluateScene3DAtTime(scene, { sourceTimeMs: 425, params: { accent: '#22c55e' }, audioAmplitude: 0.35 });
  assert.deepEqual(stateA1, stateA0);
  assert.equal(JSON.stringify(stateA1), JSON.stringify(stateA0));
  assert.equal(canonicalizeScene3D(scene), snapshotBefore);

  const fpsRates: readonly Fps[] = [24, 25, 30, 60];
  for (const fps of fpsRates) {
    const unsplit = { start: 6, dur: 96, inMs: 137.375 };
    const splitFrame = 42;
    const rightHalf = { start: splitFrame, dur: 60, inMs: computeClipSourceTimeMs(unsplit, splitFrame, fps) };
    assert.equal(computeClipSourceTimeMs(rightHalf, splitFrame, fps), rightHalf.inMs);
    for (const f of [splitFrame, splitFrame + 1, splitFrame + 17, splitFrame + 59]) {
      const tUnsplit = computeClipSourceTimeMs(unsplit, f, fps);
      const tTrimmed = computeClipSourceTimeMs(rightHalf, f, fps);
      assert.equal(Math.abs(tUnsplit - tTrimmed) < 1e-9, true, `Split drift at ${fps}fps frame ${f}`);
      const evalU = evaluateScene3DAtTime(scene, { sourceTimeMs: tUnsplit });
      const evalT = evaluateScene3DAtTime(scene, { sourceTimeMs: tTrimmed });
      assert.equal(Math.abs(evalU.tick - evalT.tick) < 1e-9, true);
    }
  }
});

test('slerpQuat & evaluateScene3DAtTime take the 20deg shortest arc across -170deg -> +170deg and sample peaks-v1 audio buckets', () => {
  const qa = eulerXYZDegToQuat([0, -170, 0]);
  const qb = eulerXYZDegToQuat([0, 170, 0]);
  const dot = Math.abs(qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3]);
  const arcDeg = (2 * Math.acos(Math.min(1, dot)) * 180) / Math.PI;
  assert.equal(Math.abs(arcDeg - 20) < 1e-6, true);

  const qMid = slerpQuat(qa, qb, 0.5);
  assert.equal(Math.abs(qMid[1]) > 0.9999 && Math.abs(qMid[3]) < 1e-6, true);

  const scene = makeSamplerScene();
  const midState = evaluateScene3DAtTime(scene, { sourceTimeMs: 1000 });
  const heroMid = midState.nodes.find((n) => n.id === 'node_hero')!;
  assert.equal(Math.abs(heroMid.quat[1]) > 0.9999 && Math.abs(heroMid.quat[3]) < 1e-6, true);
  for (const ms of [250, 500, 1000, 1500, 1750]) {
    const q = evaluateScene3DAtTime(scene, { sourceTimeMs: ms }).nodes.find((n) => n.id === 'node_hero')!.quat;
    assert.equal(Math.abs(q[1]) > 0.98, true, `Rotation crossed near 0deg at ${ms}ms: ${JSON.stringify(q)}`);
  }

  const peaks = new Uint8Array(20);
  peaks[5] = 51;
  peaks[8] = 204;
  peaks[11] = 127;
  const audioClip = { start: 10, dur: 20, inMs: 40, speed: 1.5 };
  assert.equal(sampleAudioAmplitudeAtFrame(9, 25, audioClip, peaks, 0, 1), 0);
  assert.equal(sampleAudioAmplitudeAtFrame(30, 25, audioClip, peaks, 0, 1), 0);
  assert.equal(Math.abs(sampleAudioAmplitudeAtFrame(12, 25, audioClip, peaks, 0, 1) - 0.8) < 1e-9, true);
  const smoothed = sampleAudioAmplitudeAtFrame(12, 25, audioClip, peaks, 1, 1);
  assert.equal(Math.abs(smoothed - (51 + 204 + 127) / (3 * 255)) < 1e-9, true);
  assert.equal(sampleAudioAmplitudeAtFrame(12, 25, audioClip, peaks, 0, 2), 1);
});

test('applyScene3DPatch applies immutable edits across all patch kinds and round-trips to canonical Scene3D', () => {
  const base = makeSamplerScene();
  const baseJson = canonicalizeScene3D(base);

  const patched = applyScene3DPatch(base, [
    { op: 'set_camera', patch: { fovDeg: 62, position: [0, 2, 7] } },
    { op: 'set_environment', patch: { background: '#1a1d24', exposure: 1.4, toneMapping: 'none' } },
    { op: 'set_node', nodeId: 'node_hero', patch: { name: 'HeroUpdated', scale: [1.5, 1.5, 1.5] } },
    { op: 'set_material', materialId: 'mat_box', patch: { roughness: 0.15 } },
    { op: 'set_light', lightId: 'lgt_key', patch: { intensity: 3 } },
    { op: 'upsert_keyframe', channelId: 'ch_fov', targetKind: 'camera', targetId: 'camera', property: 'fovDeg', at: 2000, ease: 'linear', value: 55 },
    { op: 'move_keyframe', channelId: 'ch_fov', fromAt: 2000, toAt: 5000 },
    { op: 'upsert_cue', id: 'cue_1', name: 'Hit', atTick: 5000 },
    { op: 'set_audio_binding', binding: null },
  ]);
  assert.equal(canonicalizeScene3D(base), baseJson);
  assert.equal(validateScene3D(patched).ok, true);
  assert.equal(patched.channels.find((c) => c.id === 'ch_fov')?.keyframes[0]?.at, 5000);
  assert.equal(patched.audioBinding, null);

  const restored = applyScene3DPatch(patched, [
    { op: 'set_camera', patch: { fovDeg: 50, position: [0, 1, 5] } },
    { op: 'set_environment', patch: { background: '#0b0d12', exposure: 1, toneMapping: 'aces' } },
    { op: 'set_node', nodeId: 'node_hero', patch: { name: 'Hero', scale: [1, 1, 1] } },
    { op: 'set_material', materialId: 'mat_box', patch: { roughness: 0.4 } },
    { op: 'set_light', lightId: 'lgt_key', patch: { intensity: 1.5 } },
    { op: 'delete_keyframe', channelId: 'ch_fov', at: 5000 },
    { op: 'delete_cue', id: 'cue_1' },
    { op: 'set_audio_binding', binding: base.audioBinding! },
  ]);
  assert.equal(canonicalizeScene3D({ ...restored, cues: undefined }), baseJson);
});

test('compile, validate, and planExport enforce mixed 2D+3D DOM/CSP, 2-clip 3D concurrency, and planHash sensitivity', () => {
  const sceneJson = canonicalizeScene3D(makeSamplerScene());
  const clip2d: MotionClip = {
    id: 'mot_2d', track: 'trk_m1', type: 'motion', start: 0, dur: 60, blockId: 'title-kinetic',
    source: { hash: HASH_HTML, ext: 'html', bytes: 128 }, revision: 1, params: {}, paramDefs: [], assets: {}, scope: 'overlay',
  };
  const audioClip: MediaClip = {
    id: 'aud_1', track: 'trk_a1', type: 'media', mediaKind: 'audio', start: 0, dur: 60,
    src: { hash: HASH_AUD, ext: 'mp3', durationMs: 4000, hasAudio: true }, inMs: 0, speed: 1, gain: 1, fadeInF: 0, fadeOutF: 0, fit: 'contain', muteSource: false,
  };
  const tracks: Timeline['tracks'] = [
    { id: 'trk_m1', kind: 'motion', name: 'Motion 2D', order: 0, muted: false, locked: false, gainDb: 0 },
    { id: 'trk_m2', kind: 'motion', name: 'Motion 3D A', order: 1, muted: false, locked: false, gainDb: 0 },
    { id: 'trk_m3', kind: 'motion', name: 'Motion 3D B', order: 2, muted: false, locked: false, gainDb: 0 },
    { id: 'trk_a1', kind: 'music', name: 'Music', order: 3, muted: false, locked: false, gainDb: 0 },
  ];
  const settings = { width: 1920, height: 1080, fps: 30 as const };

  const only2dHtml = compile(buildTimelinePlan({ settings, tracks, clips: [clip2d, audioClip] }), makeCompileOpts(sceneJson)).html;
  assert.match(only2dHtml, /frame-src 'none'/u);
  assert.match(only2dHtml, /connect-src 'none'/u);
  assert.equal(only2dHtml.includes('motion3d-host-bridge.js'), false);
  assert.equal(only2dHtml.includes('id="exec-motion3d-spec"'), false);

  const mixedPlan = buildTimelinePlan({ settings, tracks, clips: [clip2d, make3DClip(), audioClip] });
  const mixedPlayer = compile(mixedPlan, makeCompileOpts(sceneJson, { target: 'player' }));
  assert.match(mixedPlayer.html, /<canvas id="m_mot_3d--canvas"[^>]*data-motion3d-slot="m_mot_3d"/u);
  assert.match(mixedPlayer.html, /exec-studio:\/\/proj\/runtime\/motion3d-v1\/motion3d-host-bridge\.js/u);
  assert.match(mixedPlayer.html, /connect-src 'self' exec-studio:.*frame-src 'self' exec-studio:/u);
  const specMatch = /<script type="application\/json" id="exec-motion3d-spec">([\s\S]*?)<\/script>/u.exec(mixedPlayer.html);
  assert.ok(specMatch?.[1]);
  // Validated compiler output JSON matching CompiledMotion3DSpec contract.
  const parsedSpec = JSON.parse(specMatch[1]) as CompiledMotion3DSpec;
  assert.equal(parsedSpec.abi, 'motion3d-v1');
  assert.equal(parsedSpec.clips[0]?.clipId, 'mot_3d');
  assert.equal(parsedSpec.clips[0]?.audio?.peaksUrl, `exec-studio://proj/derived/${HASH_AUD}/peaks-v1.bin`);

  const mixedCapture = compile(mixedPlan, makeCompileOpts(sceneJson, { target: 'capture' }));
  assert.match(mixedCapture.html, /src="vendor\/motion3d-host-bridge\.js"/u);
  assert.match(mixedCapture.html, /connect-src 'self' execmedia:.*frame-src 'self' execmedia:/u);

  const twoOverlap: Timeline = {
    settings, tracks, clips: [make3DClip({ id: 'm3d_1', track: 'trk_m1', start: 0, dur: 60 }), make3DClip({ id: 'm3d_2', track: 'trk_m2', start: 30, dur: 60 })],
  };
  assert.deepEqual(validate(twoOverlap), []);

  const threeOverlap: Timeline = {
    settings, tracks, clips: [
      make3DClip({ id: 'm3d_1', track: 'trk_m1', start: 0, dur: 60 }),
      make3DClip({ id: 'm3d_2', track: 'trk_m2', start: 15, dur: 60 }),
      make3DClip({ id: 'm3d_3', track: 'trk_m3', start: 30, dur: 60 }),
    ],
  };
  assert.equal(validate(threeOverlap).some((v) => v.code === 'motion3d_concurrency'), true);
  assert.throws(() => compile(buildTimelinePlan(threeOverlap), makeCompileOpts(sceneJson)), (e: unknown) => e instanceof CompileError && e.code === 'motion3d_concurrency');

  const hBase = planExport(mixedPlan).planHash;
  const hSrc = planExport(buildTimelinePlan({ settings, tracks, clips: [clip2d, make3DClip({ source: { hash: HASH_3D_B, ext: MOTION3D_EXT, bytes: 1024 } }), audioClip] })).planHash;
  const hParam = planExport(buildTimelinePlan({ settings, tracks, clips: [clip2d, make3DClip({ params: { accent: '#ef4444' } }), audioClip] })).planHash;
  const hAsset = planExport(buildTimelinePlan({ settings, tracks, clips: [clip2d, make3DClip({ assets: { mdl_hero: { hash: HASH_GLB_B, ext: 'glb', bytes: 2048 } } }), audioClip] })).planHash;
  assert.equal(new Set([hBase, hSrc, hParam, hAsset]).size, 4);
});
