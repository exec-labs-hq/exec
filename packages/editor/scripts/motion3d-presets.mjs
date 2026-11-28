export const PRODUCT_ORBIT_SCENE = {
  version: 1,
  rendererAbi: 'motion3d-v1',
  durationMs: 5000,
  seed: 104729,
  environment: { background: '#0d1017', exposure: 1.15, toneMapping: 'aces' },
  camera: {
    kind: 'perspective',
    fovDeg: 38,
    near: 0.1,
    far: 100,
    position: [2.25, 0.72, 2.85],
    target: [0, -0.04, 0],
    up: [0, 1, 0],
    rollDeg: 0,
  },
  lights: [
    { id: 'light-ambient', name: 'Studio fill', kind: 'ambient', color: '#cfd8ec', intensity: 0.58 },
    { id: 'light-key', name: 'Warm key', kind: 'directional', color: '#fff1e0', intensity: 2.35, position: [3.2, 3.8, 4.0], target: [0, 0.05, 0] },
    { id: 'light-rim', name: 'Cool rim', kind: 'spot', color: '#5ea8ff', intensity: 3.1, position: [-3.4, 2.3, -2.7], target: [0, 0.08, 0], angleDeg: 44, penumbra: 0.65, distance: 18 },
  ],
  materials: [
    { id: 'mat-floor', name: 'Studio stage', preset: 'matte', color: '#141924', opacity: 1, roughness: 0.86, metalness: 0.08 },
    { id: 'mat-accent', name: 'Accent halo', preset: 'glossy', color: '#4f8cff', opacity: 0.92, roughness: 0.18, metalness: 0.35, emissive: '#3b82f6', emissiveIntensity: 0.65 },
  ],
  nodes: [
    { id: 'studio-floor', name: 'Studio floor', parentId: null, visible: true, kind: 'primitive', shape: 'cylinder', size: [5.6, 0.06, 5.6], position: [0, -0.71, 0], rotation: [0, 0, 0], scale: [1, 1, 1], materialId: 'mat-floor' },
    { id: 'accent-ring', name: 'Accent halo', parentId: null, visible: true, kind: 'primitive', shape: 'torus', size: [2.15, 0.14, 2.15], position: [0, -0.66, -0.06], rotation: [90, 0, 0], scale: [1, 1, 1], materialId: 'mat-accent' },
    { id: 'hero-device', name: 'Hero hardware', parentId: null, visible: true, kind: 'glb', modelAssetKey: 'device', clipIndex: null, clipMode: 'clamp', clipSpeed: 1, position: [0, 0, 0], rotation: [0, -28, 0], quat: [0, -0.2419219, 0, 0.9702957], scale: [1, 1, 1] },
  ],
  channels: [
    {
      id: 'ch-cam-pos', targetKind: 'camera', targetId: 'camera', property: 'position',
      keyframes: [
        { at: 0, ease: 'linear', value: [2.25, 0.72, 2.85] },
        { at: 2400, ease: 'ease-in-out', value: [1.35, 0.42, 3.15] },
        { at: 7800, ease: 'ease-out', value: [-0.36, 0.16, 3.28] },
        { at: 10000, ease: 'ease-in-out', value: [-0.34, 0.15, 3.24] },
      ],
    },
    {
      id: 'ch-cam-target', targetKind: 'camera', targetId: 'camera', property: 'target',
      keyframes: [
        { at: 0, ease: 'linear', value: [0, -0.06, 0] },
        { at: 7800, ease: 'ease-out', value: [0.34, 0.02, 0] },
        { at: 10000, ease: 'linear', value: [0.34, 0.02, 0] },
      ],
    },
    {
      id: 'ch-device-quat', targetKind: 'node', targetId: 'hero-device', property: 'quat',
      keyframes: [
        { at: 0, ease: 'linear', value: [0, -0.3255682, 0, 0.9455186] },
        { at: 2400, ease: 'ease-in-out', value: [0.0261769, -0.1305262, 0.0087265, 0.9910615] },
        { at: 7800, ease: 'ease-out', value: [0, 0.1218693, 0, 0.9925462] },
        { at: 10000, ease: 'ease-in-out', value: [0, 0.1305262, 0, 0.9914449] },
      ],
    },
    {
      id: 'ch-accent-glow', targetKind: 'material', targetId: 'mat-accent', property: 'emissiveIntensity',
      keyframes: [
        { at: 0, ease: 'linear', value: 0.25 },
        { at: 2400, ease: 'ease-out', value: 1.45 },
        { at: 7800, ease: 'ease-in-out', value: 0.75 },
      ],
    },
  ],
  paramBindings: [
    { paramKey: 'accentColor', targetKind: 'material', targetId: 'mat-accent', property: 'color' },
    { paramKey: 'orbitRange', targetKind: 'camera', targetId: 'camera', property: 'fovDeg' },
    { paramKey: 'lightIntensity', targetKind: 'light', targetId: 'light-key', property: 'intensity' },
  ],
  cues: [
    { id: 'cue-reveal-accent', name: 'Reveal accent', atTick: 2400 },
    { id: 'cue-title-settle', name: 'Title settle', atTick: 7800 },
  ],
  audioBinding: null,
};

export const CARDS_IN_DEPTH_SCENE = {
  version: 1,
  rendererAbi: 'motion3d-v1',
  durationMs: 4500,
  seed: 208493,
  environment: { background: '#0e121b', exposure: 1.08, toneMapping: 'aces' },
  camera: { kind: 'perspective', fovDeg: 40, near: 0.1, far: 100, position: [-1.45, 0.62, 3.75], target: [0, 0, 0], up: [0, 1, 0], rollDeg: -2 },
  lights: [
    { id: 'cards-ambient', name: 'Soft fill', kind: 'ambient', color: '#dce6ff', intensity: 0.72 },
    { id: 'cards-key', name: 'Top key', kind: 'directional', color: '#ffffff', intensity: 2.1, position: [2.4, 3.2, 4.2], target: [0, 0, 0] },
    { id: 'cards-rim', name: 'Depth rim', kind: 'point', color: '#60a5fa', intensity: 2.6, position: [-2.2, -1.1, 1.4], distance: 12 },
  ],
  materials: [
    { id: 'mat-card-front', name: 'Hero surface', preset: 'glossy', color: '#2563eb', opacity: 1, roughness: 0.2, metalness: 0.18, emissive: '#1d4ed8', emissiveIntensity: 0.32 },
    { id: 'mat-card-mid', name: 'Middle layer', preset: 'standard', color: '#1e293b', opacity: 0.96, roughness: 0.36, metalness: 0.24 },
    { id: 'mat-card-back', name: 'Backdrop plane', preset: 'matte', color: '#0f172a', opacity: 0.9, roughness: 0.68, metalness: 0.1, doubleSided: true },
  ],
  nodes: [
    { id: 'card-back', name: 'Back card', parentId: null, visible: true, kind: 'primitive', shape: 'plane', size: [2.15, 1.28, 1], position: [0.46, -0.24, -0.78], rotation: [-8, 16, -3], scale: [1, 1, 1], materialId: 'mat-card-back' },
    { id: 'card-mid', name: 'Mid card', parentId: null, visible: true, kind: 'primitive', shape: 'rounded-card', size: [2.05, 1.22, 0.5], position: [0.22, -0.11, -0.36], rotation: [-5, 11, -1.5], scale: [1, 1, 1], materialId: 'mat-card-mid' },
    { id: 'card-front', name: 'Hero card', parentId: null, visible: true, kind: 'primitive', shape: 'rounded-card', size: [1.96, 1.16, 0.6], position: [-0.18, 0.1, 0.28], rotation: [-4, 8, 1], scale: [1, 1, 1], materialId: 'mat-card-front' },
  ],
  channels: [
    { id: 'ch-cards-cam-pos', targetKind: 'camera', targetId: 'camera', property: 'position', keyframes: [{ at: 0, ease: 'linear', value: [-1.45, 0.62, 3.75] }, { at: 3600, ease: 'ease-in-out', value: [0.88, -0.28, 3.55] }, { at: 8500, ease: 'ease-out', value: [0, 0, 3.4] }, { at: 10000, ease: 'linear', value: [0, 0, 3.4] }] },
    { id: 'ch-cards-cam-roll', targetKind: 'camera', targetId: 'camera', property: 'rollDeg', keyframes: [{ at: 0, ease: 'linear', value: -2.5 }, { at: 8500, ease: 'ease-out', value: 0 }] },
    { id: 'ch-front-pos', targetKind: 'node', targetId: 'card-front', property: 'position', keyframes: [{ at: 0, ease: 'linear', value: [-0.24, 0.14, 0.42] }, { at: 3600, ease: 'ease-in-out', value: [-0.12, 0.08, 0.54] }, { at: 8500, ease: 'ease-out', value: [0, 0, 0] }, { at: 10000, ease: 'linear', value: [0, 0, 0] }] },
    { id: 'ch-front-rot', targetKind: 'node', targetId: 'card-front', property: 'rotation', keyframes: [{ at: 0, ease: 'linear', value: [-7, 14, 2] }, { at: 8500, ease: 'ease-out', value: [0, 0, 0] }, { at: 10000, ease: 'linear', value: [0, 0, 0] }] },
    { id: 'ch-mid-pos', targetKind: 'node', targetId: 'card-mid', property: 'position', keyframes: [{ at: 0, ease: 'linear', value: [0.24, -0.12, -0.34] }, { at: 3600, ease: 'ease-in-out', value: [0.32, -0.16, -0.48] }, { at: 8500, ease: 'ease-out', value: [0, 0, -0.08] }] },
    { id: 'ch-mid-rot', targetKind: 'node', targetId: 'card-mid', property: 'rotation', keyframes: [{ at: 0, ease: 'linear', value: [-6, 12, -2] }, { at: 8500, ease: 'ease-out', value: [0, 0, 0] }] },
    { id: 'ch-back-pos', targetKind: 'node', targetId: 'card-back', property: 'position', keyframes: [{ at: 0, ease: 'linear', value: [0.52, -0.26, -0.82] }, { at: 8500, ease: 'ease-out', value: [0, 0, -0.16] }] },
    { id: 'ch-back-rot', targetKind: 'node', targetId: 'card-back', property: 'rotation', keyframes: [{ at: 0, ease: 'linear', value: [-9, 16, -3] }, { at: 8500, ease: 'ease-out', value: [0, 0, 0] }] },
  ],
  cues: [{ id: 'cue-match-cut', name: 'Match-cut align', atTick: 8500 }],
  audioBinding: null,
};

export const AUDIO_PULSE_SCENE = {
  version: 1,
  rendererAbi: 'motion3d-v1',
  durationMs: 5000,
  seed: 319901,
  environment: { background: '#090c14', exposure: 1.2, toneMapping: 'aces' },
  camera: { kind: 'perspective', fovDeg: 42, near: 0.1, far: 100, position: [0, 0.38, 4.1], target: [0, 0, 0], up: [0, 1, 0], rollDeg: 0 },
  lights: [
    { id: 'pulse-ambient', name: 'Deep fill', kind: 'hemisphere', color: '#93c5fd', groundColor: '#0f172a', intensity: 0.65 },
    { id: 'pulse-key', name: 'Core key', kind: 'directional', color: '#f8fafc', intensity: 2.2, position: [2.8, 3.4, 3.2], target: [0, 0, 0] },
    { id: 'pulse-accent', name: 'Drop point', kind: 'point', color: '#38bdf8', intensity: 3.4, position: [0, 0, 1.6], distance: 10 },
  ],
  materials: [
    { id: 'mat-core', name: 'Metallic core', preset: 'metallic', color: '#60a5fa', opacity: 1, roughness: 0.16, metalness: 0.92, emissive: '#2563eb', emissiveIntensity: 0.85 },
    { id: 'mat-orbit', name: 'Orbital spheres', preset: 'glossy', color: '#e0f2fe', opacity: 0.95, roughness: 0.22, metalness: 0.55, emissive: '#38bdf8', emissiveIntensity: 0.45 },
  ],
  nodes: [
    { id: 'pulse-core', name: 'Hero core', parentId: null, visible: true, kind: 'primitive', shape: 'sphere', size: [1.15, 1.15, 1.15], position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], materialId: 'mat-core' },
    { id: 'orbit-rig', name: 'Orbit rig', parentId: null, visible: true, kind: 'group', position: [0, 0, 0], rotation: [12, 0, -8], scale: [1, 1, 1] },
    { id: 'pulse-swarm', name: 'Orbital swarm', parentId: 'orbit-rig', visible: true, kind: 'instanced-particles', shape: 'sphere', count: 48, spread: [3.2, 1.9, 3.2], instanceScale: 0.095, seedOffset: 7, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], materialId: 'mat-orbit' },
  ],
  channels: [
    { id: 'ch-orbit-rot', targetKind: 'node', targetId: 'orbit-rig', property: 'rotation', keyframes: [{ at: 0, ease: 'linear', value: [12, 0, -8] }, { at: 5000, ease: 'linear', value: [12, 180, 6] }, { at: 10000, ease: 'linear', value: [12, 360, -8] }] },
    { id: 'ch-drop-glow', targetKind: 'material', targetId: 'mat-core', property: 'emissiveIntensity', keyframes: [{ at: 0, ease: 'linear', value: 0.65 }, { at: 2800, ease: 'ease-in', value: 0.8 }, { at: 3000, ease: 'ease-out', value: 2.1 }, { at: 4600, ease: 'ease-out', value: 0.85 }, { at: 10000, ease: 'linear', value: 0.7 }] },
  ],
  cues: [{ id: 'cue-drop-accent', name: 'Drop accent', atTick: 3000 }],
  audioBinding: { clipId: 'unbound-audio', mode: 'amplitude', required: false, analyzerVersion: 'peaks-v1', smoothingFrames: 2, gain: 1.25, targetKind: 'node', targetId: 'pulse-core', property: 'scaleUniform', min: 0.85, max: 1.45 },
};

export const MOTION3D_PRESETS = [
  { id: 'product-orbit', name: 'Product orbit', summary: 'Studio 3-point lit hardware showcase with smooth orbit settling for title lockup.', durationMs: 5000, modelAssetKey: 'device', modelFile: 'product-orbit.glb', scene: PRODUCT_ORBIT_SCENE },
  { id: 'cards-in-depth', name: 'Cards in depth', summary: 'Three layered surfaces fanning in Z-depth parallax before aligning flat.', durationMs: 4500, modelAssetKey: null, modelFile: null, scene: CARDS_IN_DEPTH_SCENE },
  { id: 'audio-pulse', name: 'Audio pulse', summary: 'Seeded instanced spheres orbiting a metallic core with audio-reactive pulse.', durationMs: 5000, modelAssetKey: null, modelFile: null, scene: AUDIO_PULSE_SCENE },
];

export function buildPresetsManifest() {
  return { version: 1, abi: 'motion3d-v1', presets: MOTION3D_PRESETS };
}
