import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MOTION3D_RENDERER_ABI, sampleAudioAmplitudeAtFrame, SCENE3D_SCHEMA_VERSION, scene3dAssetKeys, snapFrame,
  computeClipSourceTimeMs, lerpHexColor, validateScene3D, type Scene3D,
} from '../../src/index.js';

const FPS_LIST = [24, 25, 30, 50, 60];

test('snapFrame recovers the exact integer frame for 0..100_000 at every supported fps', () => {
  for (const fps of FPS_LIST) {
    for (let f = 0; f <= 100_000; f += 1) {
      assert.equal(snapFrame(f / fps, fps), f, `fps ${fps} frame ${f}`);
      assert.equal(snapFrame((f * (1 / fps)), fps), f, `fps ${fps} frame ${f} (reciprocal)`);
    }
  }
  assert.equal(snapFrame(-3, 30), 0);
  assert.equal(snapFrame(Number.NaN, 30), 0);
  assert.equal(snapFrame(1.016, 25), 25.4);
});

test('tSec * fps float noise used to floor one frame early at 25 fps (fail-before-fix guard)', () => {
  assert.equal(Math.floor((29 / 25) * 25), 28);
  assert.equal(Math.floor(snapFrame(29 / 25, 25)), 29);
});

test('audio amplitude lands on the exact bucket on the first frame of a trimmed, offset clip at every fps', () => {
  const peaks = Uint8Array.from({ length: 4000 }, (_, i) => (i * 7) % 256);
  for (const fps of FPS_LIST) {
    for (const [start, inMs, speed] of [[0, 0, 1], [37, 1500, 1], [58, 220, 1], [29, 0, 1.5]] as const) {
      const clip = { start, dur: 600, inMs, speed };
      for (const offset of [0, 1, 17, 299]) {
        const frame = start + offset, noisy = snapFrame(frame / fps, fps);
        const bucket = Math.floor((inMs + ((offset * 1000) / fps) * speed) / 20);
        const expected = bucket < peaks.length ? peaks[bucket]! / 255 : 0;
        assert.ok(Math.abs(sampleAudioAmplitudeAtFrame(noisy, fps, clip, peaks, 0, 1) - expected) < 1e-9, `fps ${fps} start ${start} off ${offset}`);
      }
    }
  }
});

test('audio sampling tolerates sub-epsilon float drift at clip edges and honors headTrim through the shifted start', () => {
  const peaks = new Uint8Array(500).fill(255);
  const clip = { start: 29, dur: 10, inMs: 0, speed: 1 };
  assert.equal(sampleAudioAmplitudeAtFrame(29 - 1e-9, 25, clip, peaks, 0, 1), 1);
  assert.equal(sampleAudioAmplitudeAtFrame(39 - 1e-9, 25, clip, peaks, 0, 1), 0);
  // headTrimF: the runtime shifts the clip start back by the trimmed frames, so time advances from the trim point.
  assert.equal(computeClipSourceTimeMs({ start: 30 - 5, dur: 100, inMs: 250 }, 30, 25), 250 + (5 * 1000) / 25);
});

function scene(over: Partial<Scene3D> = {}): Scene3D {
  return {
    version: SCENE3D_SCHEMA_VERSION, rendererAbi: MOTION3D_RENDERER_ABI, durationMs: 2000, seed: 1,
    camera: { kind: 'perspective', fovDeg: 40, near: 0.1, far: 100, position: [0, 0, 5], target: [0, 0, 0] },
    lights: [{ id: 'l1', name: 'Key: front / fill', kind: 'ambient', color: '#fff', intensity: 1 }],
    materials: [{ id: 'm1', name: 'Metadata: brushed A/B', preset: 'matte', color: '#336699', opacity: 1, roughness: 0.5, metalness: 0 }],
    nodes: [
      { id: 'n_img', name: 'Poster', parentId: null, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], kind: 'image-plane', textureAssetKey: 'tex_a', width: 1, height: 1 },
      { id: 'n_glb', name: 'Hero', parentId: null, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], kind: 'glb', modelAssetKey: 'mdl_a', clipIndex: null },
    ],
    channels: [],
    paramBindings: [
      { paramKey: 'heroModel', targetKind: 'node', targetId: 'n_glb', property: 'modelAssetKey' },
      { paramKey: 'posterTex', targetKind: 'node', targetId: 'n_img', property: 'textureAssetKey' },
    ],
    ...over,
  };
}

test('human labels may contain ":" and "/" but script, URL and data-URL labels are still rejected', () => {
  assert.equal(validateScene3D(scene()).ok, true);
  for (const bad of ['javascript:alert(1)', 'see https://x.test', 'data:image/png;base64,AA', '<script>']) {
    const res = validateScene3D(scene({ lights: [{ id: 'l1', name: bad, kind: 'ambient', color: '#fff', intensity: 1 }] }));
    assert.equal(res.ok, false, bad);
  }
});

test('only #RGB and #RRGGBB colors are accepted, so the sampler can never turn a color into black', () => {
  for (const bad of ['rgb(255,0,0)', 'red', 'hsl(0 100% 50%)', '#ff', '#12345', '#1234567', '#ff000080']) {
    const res = validateScene3D(scene({ materials: [{ id: 'm1', name: 'M', preset: 'matte', color: bad, opacity: 1, roughness: 0.5, metalness: 0 }] }));
    assert.equal(res.ok, false, bad);
  }
  assert.equal(lerpHexColor('#f00', '#00f', 0), '#ff0000');
});

test('scene3dAssetKeys resolves bound asset keys from clip params instead of using the param name', () => {
  assert.deepEqual(scene3dAssetKeys(scene()), { models: ['mdl_a'], textures: ['tex_a'] });
  assert.deepEqual(
    scene3dAssetKeys(scene(), { heroModel: 'mdl_b', posterTex: 'tex_b' }),
    { models: ['mdl_a', 'mdl_b'], textures: ['tex_a', 'tex_b'] },
  );
  assert.deepEqual(scene3dAssetKeys(scene(), { heroModel: '../x', posterTex: 7 }), { models: ['mdl_a'], textures: ['tex_a'] });
});
