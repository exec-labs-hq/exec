import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { test } from 'node:test';
import {
  canonicalizeScene3D, MOTION3D_RENDERER_ABI, SCENE3D_SCHEMA_VERSION,
  scene3dAssetKeys, scene3dCuesToBeats, validateGlbBytes, validateScene3D, type Scene3D,
} from '../../src/index.js';

function makeValidScene(): Scene3D {
  return {
    version: SCENE3D_SCHEMA_VERSION,
    rendererAbi: MOTION3D_RENDERER_ABI,
    durationMs: 4000,
    seed: 42,
    environment: { background: '#121318', exposure: 1.2, toneMapping: 'aces' },
    camera: { kind: 'perspective', fovDeg: 45, near: 0.1, far: 500, position: [0, 1.5, 6], target: [0, 0, 0], up: [0, 1, 0], rollDeg: 0 },
    lights: [
      { id: 'lgt_amb', name: 'Ambient', kind: 'ambient', color: '#ffffff', intensity: 0.6 },
      { id: 'lgt_spot', name: 'Key Spot', kind: 'spot', color: '#ffd8a8', groundColor: '#111827', intensity: 2.5, position: [3, 5, 4], target: [0, 0, 0], angleDeg: 35, penumbra: 0.4, distance: 25 },
    ],
    materials: [{
      id: 'mat_main', name: 'Hero Metal', preset: 'metallic', color: '#3b82f6', opacity: 1, roughness: 0.25,
      metalness: 0.85, emissive: '#0f172a', emissiveIntensity: 0.5, textureAssetKey: 'tex_mat', doubleSided: true,
    }],
    nodes: [
      { id: 'grp_root', name: 'Root', parentId: null, visible: true, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], kind: 'group' },
      { id: 'node_prim', name: 'Card', parentId: 'grp_root', position: [-1, 0, 0], rotation: [0, 15, 0], quat: [0, 0, 0, 1], scale: [1, 1, 1], materialId: 'mat_main', kind: 'primitive', shape: 'rounded-card', size: [1.6, 0.9, 0.1] },
      { id: 'node_img', name: 'Poster', parentId: 'grp_root', position: [1, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], kind: 'image-plane', textureAssetKey: 'tex_card', width: 2, height: 1 },
      { id: 'node_pts', name: 'Dust', parentId: 'grp_root', position: [0, 0, -1], rotation: [0, 0, 0], scale: [1, 1, 1], kind: 'instanced-particles', shape: 'sphere', count: 64, spread: [4, 2, 4], instanceScale: 0.12, seedOffset: 7 },
      { id: 'node_glb', name: 'Product', parentId: 'grp_root', position: [0, 0.2, 0], rotation: [0, 0, 0], scale: [1, 1, 1], kind: 'glb', modelAssetKey: 'mdl_default', clipIndex: 0, clipMode: 'loop', clipSpeed: 1.25 },
    ],
    channels: [
      {
        id: 'ch_cam_pos', targetKind: 'camera', targetId: 'camera', property: 'position',
        keyframes: [
          { at: 0, ease: 'linear', value: [0, 1.5, 6] },
          { at: 5000, ease: 'ease-in-out', value: [1, 2, 5] },
          { at: 10_000, ease: 'ease-out', value: [0, 1.5, 6] },
        ],
      },
      {
        id: 'ch_prim_rot', targetKind: 'node', targetId: 'node_prim', property: 'rotation',
        keyframes: [{ at: 0, ease: 'step', value: [0, 0, 0] }, { at: 10_000, ease: 'ease-in', value: [0, 180, 0] }],
      },
    ],
    paramBindings: [
      { paramKey: 'heroModel', targetKind: 'node', targetId: 'node_glb', property: 'modelAssetKey' },
      { paramKey: 'posterTex', targetKind: 'node', targetId: 'node_img', property: 'textureAssetKey' },
      { paramKey: 'brandColor', targetKind: 'material', targetId: 'mat_main', property: 'color' },
    ],
    cues: [
      { id: 'cue_drop', name: 'Drop', atTick: 5000 },
      { id: 'cue_intro', name: 'Intro', atTick: 0 },
      { id: 'cue_outro', name: 'Outro', atTick: 7500 },
    ],
    audioBinding: {
      clipId: 'aud_1', mode: 'amplitude', required: true, analyzerVersion: 'peaks-v1',
      smoothingFrames: 2, gain: 1.2, targetKind: 'node', targetId: 'node_prim', property: 'scaleUniform', min: 0.9, max: 1.35,
    },
  };
}

function expectSceneErr(raw: unknown, expectedCode: string): void {
  const res = validateScene3D(raw);
  if (res.ok) assert.fail(`Expected Scene3D error "${expectedCode}"`);
  assert.equal(res.errors.some((e) => e.code === expectedCode), true, `Expected "${expectedCode}" in ${JSON.stringify(res.errors)}`);
}

function expectGlbErr(bytes: Uint8Array, expectedCode: string): void {
  const res = validateGlbBytes(bytes);
  if (res.ok) assert.fail(`Expected GLB error "${expectedCode}"`);
  assert.equal(res.code, expectedCode);
}

function makePngBytes(width: number, height: number): Uint8Array {
  const out = new Uint8Array(36);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x89504e47, false);
  dv.setUint32(4, 0x0d0a1a0a, false);
  dv.setUint32(8, 13, false);
  dv.setUint32(12, 0x49484452, false);
  dv.setUint32(16, width, false);
  dv.setUint32(20, height, false);
  out[24] = 8;
  out[25] = 6;
  return out;
}

function makeJpegBytes(width: number, height: number): Uint8Array {
  const out = new Uint8Array(20);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, 0xffd8, false);
  out[2] = 0xff;
  out[3] = 0xc0;
  dv.setUint16(4, 11, false);
  out[6] = 8;
  dv.setUint16(7, height, false);
  dv.setUint16(9, width, false);
  out[15] = 0xff;
  out[16] = 0xd9;
  return out;
}

function buildGlb(gltf: unknown, bin?: Uint8Array): Uint8Array {
  const rawJson = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonLen = rawJson.byteLength + ((4 - (rawJson.byteLength % 4)) % 4);
  const binLen = bin ? bin.byteLength + ((4 - (bin.byteLength % 4)) % 4) : 0;
  const totalLen = 20 + jsonLen + (bin ? 8 + binLen : 0);
  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(rawJson, 20);
  out.fill(0x20, 20 + rawJson.byteLength, 20 + jsonLen);
  if (bin) {
    const off = 20 + jsonLen;
    dv.setUint32(off, binLen, true);
    dv.setUint32(off + 4, 0x004e4942, true);
    out.set(bin, off + 8);
  }
  return out;
}

test('validateScene3D accepts full perspective & orthographic scenes, canonicalizes keys, and extracts assets/cues', () => {
  const perspective = makeValidScene();
  assert.equal(validateScene3D(perspective).ok, true);

  const orthographic: Scene3D = {
    ...makeValidScene(),
    camera: { kind: 'orthographic', fovDeg: 35, orthoHeight: 8, near: 0.1, far: 200, position: [0, 4, 10], target: [0, 0, 0] },
  };
  assert.equal(validateScene3D(orthographic).ok, true);

  const shuffled: Record<string, unknown> = {
    channels: perspective.channels, nodes: perspective.nodes, materials: perspective.materials, lights: perspective.lights,
    camera: { target: [0, 0, 0], position: [0, 1.5, 6], far: 500, near: 0.1, fovDeg: 45, kind: 'perspective', rollDeg: 0, up: [0, 1, 0] },
    environment: { toneMapping: 'aces', exposure: 1.2, background: '#121318' },
    audioBinding: perspective.audioBinding, cues: perspective.cues, paramBindings: perspective.paramBindings,
    seed: 42, durationMs: 4000, rendererAbi: 'motion3d-v1', version: 1,
  };
  const resShuffled = validateScene3D(shuffled);
  if (!resShuffled.ok) assert.fail(JSON.stringify(resShuffled.errors));
  assert.equal(canonicalizeScene3D(perspective), canonicalizeScene3D(resShuffled.scene));

  assert.deepEqual(scene3dAssetKeys(perspective), { models: ['mdl_default'], textures: ['tex_card', 'tex_mat'] });
  assert.deepEqual(scene3dCuesToBeats(perspective), [
    { id: 'cue_intro', label: 'Intro', startMs: 0, durationMs: 2000, endMs: 2000 },
    { id: 'cue_drop', label: 'Drop', startMs: 2000, durationMs: 1000, endMs: 3000 },
    { id: 'cue_outro', label: 'Outro', startMs: 3000, durationMs: 1000, endMs: 4000 },
  ]);
  assert.deepEqual(scene3dCuesToBeats({ ...perspective, cues: [] }), []);
});

test('validateScene3D rejects bad headers, unknown/unsafe fields, transform/camera faults, graph cycles/depth, and caps', () => {
  expectSceneErr({ ...makeValidScene(), version: 2 }, 'version');
  expectSceneErr({ ...makeValidScene(), rendererAbi: 'motion3d-v0' }, 'abi');
  expectSceneErr({ ...makeValidScene(), extraField: true }, 'unknown_key');
  expectSceneErr({ ...makeValidScene(), camera: { ...makeValidScene().camera, sneaked: 1 } }, 'unknown_key');
  expectSceneErr({ ...makeValidScene(), environment: { background: 'http://evil.example/bg' } }, 'unsafe_string');
  expectSceneErr({ ...makeValidScene(), lights: [{ ...makeValidScene().lights[0]!, name: 'javascript:alert(1)' }] }, 'unsafe_string');
  expectSceneErr({ ...makeValidScene(), materials: [{ ...makeValidScene().materials[0]!, textureAssetKey: '../secret' }] }, 'unsafe_string');
  expectSceneErr({ ...makeValidScene(), durationMs: Number.NaN }, 'range');
  expectSceneErr({ ...makeValidScene(), camera: { ...makeValidScene().camera, fovDeg: Number.POSITIVE_INFINITY } }, 'range');
  expectSceneErr({ ...makeValidScene(), nodes: [{ ...makeValidScene().nodes[0]!, scale: [1, 0, 1] }] }, 'scale');
  expectSceneErr({ ...makeValidScene(), nodes: [{ ...makeValidScene().nodes[0]!, scale: [1, -0.5, 1] }] }, 'scale');
  expectSceneErr({ ...makeValidScene(), camera: { ...makeValidScene().camera, position: [1, 2, 3], target: [1, 2, 3] } }, 'camera');
  expectSceneErr({ ...makeValidScene(), camera: { ...makeValidScene().camera, near: 10, far: 10 } }, 'camera');

  const base = makeValidScene();
  expectSceneErr({ ...base, channels: [], paramBindings: [], audioBinding: null, nodes: [
    { ...base.nodes[0]!, id: 'n_a', parentId: 'n_b' }, { ...base.nodes[0]!, id: 'n_b', parentId: 'n_a' },
  ] }, 'cycle');
  const deepNodes = Array.from({ length: 17 }, (_, i) => ({
    id: `g_${i}`, name: `G${i}`, parentId: i === 0 ? null : `g_${i - 1}`, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], kind: 'group' as const,
  }));
  expectSceneErr({ ...base, channels: [], paramBindings: [], audioBinding: null, nodes: deepNodes }, 'depth');
  expectSceneErr({ ...base, lights: [...base.lights, { ...base.lights[0]!, id: 'grp_root' }] }, 'duplicate_id');
  expectSceneErr({ ...base, channels: [{ id: 'ch_bad', targetKind: 'node', targetId: 'missing', property: 'position', keyframes: [] }] }, 'ref');
  expectSceneErr({ ...base, channels: [{ ...base.channels[0]!, keyframes: [{ at: 5000, ease: 'linear', value: [0, 1, 5] }, { at: 5000, ease: 'linear', value: [0, 2, 5] }] }] }, 'keyframe_at');
  expectSceneErr({ ...base, channels: [{ ...base.channels[0]!, keyframes: [{ at: 6000, ease: 'linear', value: [0, 1, 5] }, { at: 2000, ease: 'linear', value: [0, 2, 5] }] }] }, 'keyframe_at');
  expectSceneErr({ ...base, nodes: [{ ...base.nodes[0]!, quat: [0, 0, 0, 0] }] }, 'quat');

  const drawCallOverflow = Array.from({ length: 101 }, (_, i) => ({
    id: `p_${i}`, name: `P${i}`, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], kind: 'primitive' as const, shape: 'box' as const,
  }));
  expectSceneErr({ ...base, channels: [], paramBindings: [], audioBinding: null, nodes: drawCallOverflow }, 'limits');
  expectSceneErr({ ...base, channels: [], paramBindings: [], audioBinding: null, nodes: [
    { id: 'pt_single', name: 'Pt', position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], kind: 'instanced-particles', shape: 'box', count: 513, spread: [1, 1, 1], instanceScale: 0.1 },
  ] }, 'range');
  expectSceneErr({ ...base, channels: [], paramBindings: [], audioBinding: null, nodes: [
    { id: 'pt_1', name: 'Pt1', position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], kind: 'instanced-particles', shape: 'box', count: 300, spread: [1, 1, 1], instanceScale: 0.1 },
    { id: 'pt_2', name: 'Pt2', position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], kind: 'instanced-particles', shape: 'box', count: 300, spread: [1, 1, 1], instanceScale: 0.1 },
  ] }, 'limits');
});

test('validateGlbBytes validates binary GLB with embedded 2x2 PNG/JPEG and rejects malformed/hostile payloads', () => {
  const bin = new Uint8Array(100);
  bin.set(makePngBytes(2, 2), 44);
  bin.set(makeJpegBytes(2, 2), 80);
  const validGltf = {
    asset: { version: '2.0' }, buffers: [{ byteLength: 100 }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 6 },
      { buffer: 0, byteOffset: 44, byteLength: 36 }, { buffer: 0, byteOffset: 80, byteLength: 20 },
    ],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }, { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 4 }] }],
    nodes: [{ children: [1] }, { mesh: 0 }],
    images: [{ mimeType: 'image/png', bufferView: 2 }, { mimeType: 'image/jpeg', bufferView: 3 }],
    textures: [{ source: 0 }, { source: 1 }], animations: [{}],
  };

  const okRes = validateGlbBytes(buildGlb(validGltf, bin));
  if (!okRes.ok) assert.fail(okRes.message);
  assert.deepEqual(okRes.summary, {
    byteLength: okRes.summary.byteLength, vertices: 3, triangles: 1, drawCalls: 1, textures: 2, estimatedGpuBytes: 86, animationCount: 1,
  });

  expectGlbErr(new Uint8Array(12), 'glb_size');
  const badMagic = buildGlb(validGltf, bin);
  badMagic[0] = 0x00;
  expectGlbErr(badMagic, 'glb_magic');
  const badVer = buildGlb(validGltf, bin);
  new DataView(badVer.buffer).setUint32(4, 1, true);
  expectGlbErr(badVer, 'glb_version');
  const badLen = buildGlb(validGltf, bin);
  new DataView(badLen.buffer).setUint32(8, badLen.byteLength + 4, true);
  expectGlbErr(badLen, 'glb_length');

  expectGlbErr(buildGlb({ ...validGltf, buffers: [{ byteLength: 100, uri: 'ext.bin' }] }, bin), 'glb_external_uri');
  expectGlbErr(buildGlb({ ...validGltf, images: [{ uri: 'tex.png' }] }, bin), 'glb_external_uri');
  expectGlbErr(buildGlb({ ...validGltf, extensionsUsed: ['KHR_draco_mesh_compression'] }, bin), 'glb_extensions');

  const bigPngBin = new Uint8Array(bin);
  bigPngBin.set(makePngBytes(2049, 2), 44);
  expectGlbErr(buildGlb(validGltf, bigPngBin), 'glb_texture_dimensions');
  const bigJpegBin = new Uint8Array(bin);
  bigJpegBin.set(makeJpegBytes(2, 2049), 80);
  expectGlbErr(buildGlb(validGltf, bigJpegBin), 'glb_texture_dimensions');

  expectGlbErr(buildGlb({
    asset: { version: '2.0' },
    accessors: [{ componentType: 5126, count: 3, type: 'VEC3' }, { componentType: 5125, count: 600_003, type: 'SCALAR' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    nodes: [{ mesh: 0 }],
  }), 'glb_triangles');
  expectGlbErr(buildGlb({ ...validGltf, nodes: Array.from({ length: 101 }, () => ({ mesh: 0 })) }, bin), 'glb_draw_calls');
  expectGlbErr(buildGlb({ ...validGltf, nodes: [{ children: [1] }, { children: [0] }] }, bin), 'glb_node_cycle');
  expectGlbErr(buildGlb({ ...validGltf, bufferViews: [{ buffer: 0, byteOffset: 80, byteLength: 24 }] }, bin), 'glb_buffer_view_bounds');
});
