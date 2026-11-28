export const MOTION3D_EXT = 'motion3d' as const;
export const GLB_EXT = 'glb' as const;
export const MOTION3D_RENDERER_ABI = 'motion3d-v1' as const;
export const SCENE3D_SCHEMA_VERSION = 1 as const;
export const SCENE3D_TICKS = 10_000 as const;

export const MAX_SCENE3D_SOURCE_BYTES = 131_072 as const;
export const MAX_SCENE3D_WIRE_BYTES = 262_144 as const;
export const MAX_GLB_BYTES = 33_554_432 as const;
export const MAX_GLB_JSON_BYTES = 2_097_152 as const;
export const MAX_TEXTURE_EDGE_PX = 2048 as const;
export const MAX_DECODED_TRIANGLES = 200_000 as const;
export const MAX_DECODED_VERTICES = 400_000 as const;
export const MAX_DRAW_CALLS = 100 as const;
export const MAX_CONCURRENT_3D_CLIPS = 2 as const;
export const MAX_AGGREGATE_GPU_BYTES = 134_217_728 as const;

export const MAX_SCENE3D_NODES = 64 as const;
export const MAX_SCENE3D_NODE_DEPTH = 16 as const;
export const MAX_GLB_NODE_DEPTH = 32 as const;
export const MAX_SCENE3D_LIGHTS = 8 as const;
export const MAX_SCENE3D_MATERIALS = 32 as const;
export const MAX_SCENE3D_CHANNELS = 128 as const;
export const MAX_SCENE3D_KEYFRAMES = 64 as const;
export const MAX_SCENE3D_INSTANCES = 512 as const;
export const MAX_SCENE3D_CUES = 64 as const;
export const MAX_SCENE3D_PARAM_BINDINGS = 64 as const;
export const MIN_SCENE3D_DURATION_MS = 100 as const;
export const MAX_SCENE3D_DURATION_MS = 1_800_000 as const;
export const MAX_SCENE3D_SEED = 2_147_483_647 as const;

export type Vec3 = [number, number, number];
export type Quat4 = [number, number, number, number];
export type Scene3DEase = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'step';

export interface Scene3DEnvironment {
  background?: string | null;
  exposure?: number;
  toneMapping?: 'aces' | 'none';
}

export interface Scene3DCamera {
  kind: 'perspective' | 'orthographic';
  fovDeg: number;
  orthoHeight?: number;
  near: number;
  far: number;
  position: Vec3;
  target: Vec3;
  up?: Vec3;
  rollDeg?: number;
}

export interface Scene3DLight {
  id: string;
  name: string;
  kind: 'ambient' | 'hemisphere' | 'directional' | 'point' | 'spot';
  color: string;
  groundColor?: string;
  intensity: number;
  position?: Vec3;
  target?: Vec3;
  angleDeg?: number;
  penumbra?: number;
  distance?: number;
}

export interface Scene3DMaterial {
  id: string;
  name: string;
  preset: 'standard' | 'matte' | 'glossy' | 'metallic' | 'glass' | 'unlit';
  color: string;
  opacity: number;
  roughness: number;
  metalness: number;
  emissive?: string;
  emissiveIntensity?: number;
  textureAssetKey?: string;
  doubleSided?: boolean;
}

export interface Scene3DNodeBase {
  id: string;
  name: string;
  parentId?: string | null;
  visible?: boolean;
  position: Vec3;
  rotation: Vec3;
  quat?: Quat4;
  scale: Vec3;
  materialId?: string;
}

export type Scene3DNode =
  | (Scene3DNodeBase & { kind: 'primitive'; shape: 'box' | 'sphere' | 'cylinder' | 'plane' | 'torus' | 'rounded-card'; size?: Vec3 })
  | (Scene3DNodeBase & { kind: 'group' })
  | (Scene3DNodeBase & { kind: 'image-plane'; textureAssetKey: string; width: number; height: number })
  | (Scene3DNodeBase & { kind: 'instanced-particles'; shape: 'sphere' | 'box' | 'plane'; count: number; spread: Vec3; instanceScale: number; seedOffset?: number })
  | (Scene3DNodeBase & { kind: 'glb'; modelAssetKey: string; clipIndex?: number | null; clipMode?: 'clamp' | 'loop' | 'pingpong'; clipSpeed?: number });

export type Scene3DTargetKind = 'camera' | 'node' | 'light' | 'material';
export type Scene3DKeyframeValue = number | boolean | string | Vec3 | Quat4;

export interface Scene3DKeyframe {
  at: number;
  ease: Scene3DEase;
  value: Scene3DKeyframeValue;
}

export interface Scene3DChannel {
  id: string;
  targetKind: Scene3DTargetKind;
  targetId: string;
  property: string;
  keyframes: Scene3DKeyframe[];
}

export interface Scene3DParamBinding {
  paramKey: string;
  targetKind: Scene3DTargetKind;
  targetId: string;
  property: string;
}

export interface Scene3DCue {
  id: string;
  name: string;
  atTick: number;
}

export interface Scene3DAudioBinding {
  clipId: string;
  mode: 'amplitude';
  required: boolean;
  analyzerVersion: 'peaks-v1';
  smoothingFrames?: number;
  gain?: number;
  targetKind: 'node' | 'material' | 'light' | 'camera';
  targetId: string;
  property: 'scaleUniform' | 'emissiveIntensity' | 'intensity' | 'fovDelta' | 'positionY';
  min: number;
  max: number;
}

export interface Scene3D {
  version: 1;
  rendererAbi: 'motion3d-v1';
  durationMs: number;
  seed: number;
  environment?: Scene3DEnvironment;
  camera: Scene3DCamera;
  lights: Scene3DLight[];
  materials: Scene3DMaterial[];
  nodes: Scene3DNode[];
  channels: Scene3DChannel[];
  paramBindings?: Scene3DParamBinding[];
  cues?: Scene3DCue[];
  audioBinding?: Scene3DAudioBinding | null;
}

export type Scene3DPatchOp =
  | { op: 'set_camera'; patch: Partial<Omit<Scene3DCamera, 'kind'>> & { kind?: Scene3DCamera['kind'] } }
  | { op: 'set_environment'; patch: Scene3DEnvironment }
  | { op: 'set_node'; nodeId: string; patch: Partial<Pick<Scene3DNodeBase, 'name' | 'visible' | 'position' | 'rotation' | 'quat' | 'scale' | 'materialId'>> & { size?: Vec3; width?: number; height?: number; modelAssetKey?: string; textureAssetKey?: string } }
  | { op: 'set_material'; materialId: string; patch: Partial<Omit<Scene3DMaterial, 'id'>> }
  | { op: 'set_light'; lightId: string; patch: Partial<Omit<Scene3DLight, 'id'>> }
  | { op: 'upsert_keyframe'; channelId?: string; targetKind: Scene3DTargetKind; targetId: string; property: string; at: number; ease: Scene3DEase; value: Scene3DKeyframeValue }
  | { op: 'move_keyframe'; channelId: string; fromAt: number; toAt: number }
  | { op: 'delete_keyframe'; channelId: string; at: number }
  | { op: 'upsert_cue'; id: string; name: string; atTick: number }
  | { op: 'delete_cue'; id: string }
  | { op: 'set_audio_binding'; binding: Scene3DAudioBinding | null };

export interface CompiledMotion3DSpec {
  version: 1;
  abi: 'motion3d-v1';
  mode: 'preview' | 'export';
  target: 'player' | 'capture';
  width: number;
  height: number;
  fps: number;
  realmUrl: string;
  clips: Array<{
    clipId: string;
    compId: string;
    revision: number;
    sourceHash: string;
    startF: number;
    durF: number;
    headTrimF: number;
    inMs: number;
    sourceDurationMs: number;
    scope: 'full' | 'overlay';
    params: Record<string, string | number | boolean>;
    assetUrls: Record<string, string>;
    audio?: {
      clipId: string;
      peaksUrl: string;
      audioStartF: number;
      audioDurF: number;
      audioInMs: number;
      audioSpeed: number;
      missing: boolean;
      required: boolean;
    } | null;
    scene: Scene3D | null;
  }>;
}
