import {
  SCENE3D_TICKS, type Quat4, type Scene3D, type Scene3DAudioBinding, type Scene3DCamera,
  type Scene3DChannel, type Scene3DLight, type Scene3DMaterial, type Scene3DNode, type Vec3,
} from './types.js';
import {
  applyScene3DEase, eulerXYZDegToQuat, lerpHexColor, lerpNumber,
  lerpVec3, normalizeQuat, quatToEulerXYZDeg, slerpQuat,
} from './math.js';

export interface EvaluatedScene3DEnvironment { background: string | null; exposure: number; toneMapping: 'aces' | 'none' }
export interface EvaluatedScene3DCamera extends Scene3DCamera { up: Vec3; rollDeg: number }
export type EvaluatedScene3DNode = Scene3DNode & { visible: boolean; quat: Quat4; glbClipTimeSec?: number };

export interface EvaluatedScene3DState {
  tick: number;
  sourceTimeMs: number;
  environment: EvaluatedScene3DEnvironment;
  camera: EvaluatedScene3DCamera;
  lights: Scene3DLight[];
  materials: Scene3DMaterial[];
  nodes: EvaluatedScene3DNode[];
}

export interface EvaluateScene3DOptions {
  sourceTimeMs: number;
  params?: Readonly<Record<string, string | number | boolean>>;
  audioAmplitude?: number;
  glbClipDurationsSec?: Readonly<Record<string, number>>;
}

interface EvalTargets {
  camera: EvaluatedScene3DCamera;
  lights: ReadonlyMap<string, Scene3DLight>;
  materials: ReadonlyMap<string, Scene3DMaterial>;
  nodes: ReadonlyMap<string, EvaluatedScene3DNode>;
}

const FRAME_EPSILON = 1e-6;

/** Converts seconds to a frame index, snapping float noise (e.g. 28.999999999999996 at 25 fps) to the exact integer frame. */
export function snapFrame(timeSec: number, fps: number): number {
  const safeFps = fps > 0 && Number.isFinite(fps) ? fps : 30;
  const raw = Math.max(0, Number.isFinite(timeSec) ? timeSec : 0) * safeFps;
  const nearest = Math.round(raw);
  return Math.abs(raw - nearest) < FRAME_EPSILON ? nearest : raw;
}

export function computeClipSourceTimeMs(clip: { start: number; dur: number; inMs?: number }, frame: number, fps: number): number {
  const safeFps = fps > 0 && Number.isFinite(fps) ? fps : 30;
  return (clip.inMs ?? 0) + ((frame - clip.start) * 1000) / safeFps;
}

export function sourceTimeMsToTick(sourceTimeMs: number, durationMs: number): number {
  if (!Number.isFinite(durationMs) || durationMs <= 0 || !Number.isFinite(sourceTimeMs)) return 0;
  return (Math.min(durationMs, Math.max(0, sourceTimeMs)) / durationMs) * SCENE3D_TICKS;
}

export function sampleAudioAmplitudeAtFrame(
  projectFrame: number, fps: number, audioClip: { start: number; dur: number; inMs: number; speed: number },
  peaks: Uint8Array | undefined, smoothingFrames = 1, gain = 1,
): number {
  if (!peaks || peaks.length === 0 || !Number.isFinite(fps) || fps <= 0 || audioClip.dur <= 0) return 0;
  if (projectFrame < audioClip.start - FRAME_EPSILON || projectFrame >= audioClip.start + audioClip.dur - FRAME_EPSILON) return 0;
  const radius = Math.max(0, Math.floor(Number.isFinite(smoothingFrames) ? smoothingFrames : 1));
  const centerF = Math.floor(projectFrame + FRAME_EPSILON);
  const lo = Math.max(audioClip.start, centerF - radius);
  const hi = Math.min(audioClip.start + audioClip.dur - 1, centerF + radius);
  if (lo > hi) return 0;

  let sum = 0;
  let count = 0;
  for (let f = lo; f <= hi; f += 1) {
    const audioSourceMs = audioClip.inMs + (((f - audioClip.start) * 1000) / fps) * audioClip.speed;
    const bucket = Math.floor(audioSourceMs / 20);
    sum += bucket >= 0 && bucket < peaks.length ? (peaks[bucket] ?? 0) / 255 : 0;
    count += 1;
  }
  const safeGain = Number.isFinite(gain) ? Math.max(0, gain) : 1;
  return count === 0 ? 0 : Math.min(1, Math.max(0, (sum / count) * safeGain));
}

function isVec3Value(v: unknown): v is Vec3 {
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
}

function isQuat4Value(v: unknown): v is Quat4 {
  return Array.isArray(v) && v.length === 4 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
}

function applyAxisProp(vec: Vec3, prop: string, prefix: string, val: number): boolean {
  if (prop === `${prefix}X`) { vec[0] = val; return true; }
  if (prop === `${prefix}Y`) { vec[1] = val; return true; }
  if (prop === `${prefix}Z`) { vec[2] = val; return true; }
  return false;
}

function assignTargetProp(targetKind: string, targetId: string, prop: string, val: unknown, ctx: EvalTargets): void {
  const isNum = typeof val === 'number' && Number.isFinite(val);
  if (targetKind === 'camera') {
    if (prop === 'position' && isVec3Value(val)) ctx.camera.position = [...val];
    else if (prop === 'target' && isVec3Value(val)) ctx.camera.target = [...val];
    else if (isNum && prop === 'fovDeg') ctx.camera.fovDeg = val;
    else if (isNum && prop === 'orthoHeight') ctx.camera.orthoHeight = val;
    else if (isNum && prop === 'rollDeg') ctx.camera.rollDeg = val;
    else if (isNum && !applyAxisProp(ctx.camera.position, prop, 'position', val)) applyAxisProp(ctx.camera.target, prop, 'target', val);
  } else if (targetKind === 'light') {
    const light = ctx.lights.get(targetId);
    if (!light) return;
    if (prop === 'intensity' && isNum) light.intensity = Math.max(0, val);
    else if (prop === 'position' && isVec3Value(val)) light.position = [...val];
    else if (prop === 'color' && typeof val === 'string') light.color = val;
    else if (prop === 'groundColor' && typeof val === 'string') light.groundColor = val;
  } else if (targetKind === 'material') {
    const mat = ctx.materials.get(targetId);
    if (!mat) return;
    if (prop === 'color' && typeof val === 'string') mat.color = val;
    else if (prop === 'emissive' && typeof val === 'string') mat.emissive = val;
    else if (prop === 'textureAssetKey' && typeof val === 'string') mat.textureAssetKey = val;
    else if (prop === 'doubleSided' && typeof val === 'boolean') mat.doubleSided = val;
    else if (isNum && prop === 'opacity') mat.opacity = Math.min(1, Math.max(0, val));
    else if (isNum && prop === 'roughness') mat.roughness = Math.min(1, Math.max(0, val));
    else if (isNum && prop === 'metalness') mat.metalness = Math.min(1, Math.max(0, val));
    else if (isNum && prop === 'emissiveIntensity') mat.emissiveIntensity = Math.max(0, val);
  } else if (targetKind === 'node') {
    const node = ctx.nodes.get(targetId);
    if (!node) return;
    if (prop === 'visible' && typeof val === 'boolean') node.visible = val;
    else if (prop === 'position' && isVec3Value(val)) node.position = [...val];
    else if (prop === 'scale' && isVec3Value(val)) node.scale = [...val];
    else if ((prop === 'scale' || prop === 'scaleUniform') && isNum && val > 0) node.scale = [val, val, val];
    else if (prop === 'rotation' && isVec3Value(val)) {
      node.quat = eulerXYZDegToQuat(val);
      node.rotation = quatToEulerXYZDeg(node.quat);
    } else if (prop === 'quat' && isQuat4Value(val)) {
      node.quat = normalizeQuat(val);
      node.rotation = quatToEulerXYZDeg(node.quat);
    } else if (prop === 'textureAssetKey' && typeof val === 'string' && node.kind === 'image-plane') node.textureAssetKey = val;
    else if (prop === 'modelAssetKey' && typeof val === 'string' && node.kind === 'glb') node.modelAssetKey = val;
    else if (prop === 'clipSpeed' && isNum && val > 0 && node.kind === 'glb') node.clipSpeed = val;
    else if (prop === 'instanceScale' && isNum && val > 0 && node.kind === 'instanced-particles') node.instanceScale = val;
    else if (isNum) applyAxisProp(node.position, prop, 'position', val);
  }
}

function evaluateChannel(ch: Scene3DChannel, tick: number, ctx: EvalTargets): void {
  if (ch.keyframes.length === 0) return;
  const idx = ch.keyframes.findIndex((kf) => kf.at > tick);
  const from = ch.keyframes[idx === -1 ? ch.keyframes.length - 1 : Math.max(0, idx - 1)]!;
  const to = idx > 0 ? ch.keyframes[idx]! : from;
  const t = from === to || to.at <= from.at ? 0 : applyScene3DEase(to.ease, (tick - from.at) / (to.at - from.at));

  if (ch.targetKind === 'node' && ch.property === 'rotation' && isVec3Value(from.value) && isVec3Value(to.value)) {
    assignTargetProp('node', ch.targetId, 'quat', slerpQuat(eulerXYZDegToQuat(from.value), eulerXYZDegToQuat(to.value), t), ctx);
    return;
  }
  if (ch.targetKind === 'node' && ch.property === 'quat' && isQuat4Value(from.value) && isQuat4Value(to.value)) {
    assignTargetProp('node', ch.targetId, 'quat', slerpQuat(from.value, to.value, t), ctx);
    return;
  }
  let val: unknown = from.value;
  if (typeof from.value === 'number' && typeof to.value === 'number') val = lerpNumber(from.value, to.value, t);
  else if (isVec3Value(from.value) && isVec3Value(to.value)) val = lerpVec3(from.value, to.value, t);
  else if (typeof from.value === 'string' && typeof to.value === 'string') val = ch.property === 'color' ? lerpHexColor(from.value, to.value, t) : (t < 1 ? from.value : to.value);
  else if (typeof from.value === 'boolean' && typeof to.value === 'boolean') val = t < 1 ? from.value : to.value;
  assignTargetProp(ch.targetKind, ch.targetId, ch.property, val, ctx);
}

function applyAudioModulation(binding: Scene3DAudioBinding | null | undefined, audioAmplitude: number | undefined, ctx: EvalTargets): void {
  if (!binding) return;
  const rawAmp = audioAmplitude ?? 0;
  const amp = Math.min(1, Math.max(0, Number.isFinite(rawAmp) ? rawAmp : 0));
  const mod = binding.min + amp * (binding.max - binding.min);
  if (binding.targetKind === 'node') {
    const node = ctx.nodes.get(binding.targetId);
    if (!node) return;
    if (binding.property === 'scaleUniform') {
      const s = Math.max(1e-4, mod);
      node.scale = [node.scale[0] * s, node.scale[1] * s, node.scale[2] * s];
    } else if (binding.property === 'positionY') node.position[1] = mod;
  } else if (binding.targetKind === 'material' && binding.property === 'emissiveIntensity') {
    const mat = ctx.materials.get(binding.targetId);
    if (mat) mat.emissiveIntensity = Math.max(0, mod);
  } else if (binding.targetKind === 'light') {
    const light = ctx.lights.get(binding.targetId);
    if (light && binding.property === 'intensity') light.intensity = Math.max(0, mod);
    else if (light && binding.property === 'positionY' && light.position) light.position[1] = mod;
  } else if (binding.targetKind === 'camera') {
    if (binding.property === 'fovDelta') ctx.camera.fovDeg = Math.min(140, Math.max(5, ctx.camera.fovDeg + mod));
    else if (binding.property === 'positionY') ctx.camera.position[1] = mod;
  }
}

function computeGlbClipTimeSec(clampedMs: number, durationMs: number, mode: 'clamp' | 'loop' | 'pingpong' | undefined, speed: number | undefined, clipDurSec: number | undefined): number {
  const cycleSec = clipDurSec !== undefined && clipDurSec > 0 ? clipDurSec : durationMs / 1000;
  if (!Number.isFinite(cycleSec) || cycleSec <= 0) return 0;
  const rawSec = (clampedMs / 1000) * (speed ?? 1);
  if (mode === 'clamp') return Math.min(cycleSec, Math.max(0, rawSec));
  if (mode === 'pingpong') {
    const period = cycleSec * 2;
    const phase = ((rawSec % period) + period) % period;
    return phase <= cycleSec ? phase : period - phase;
  }
  return ((rawSec % cycleSec) + cycleSec) % cycleSec;
}

export function evaluateScene3DAtTime(scene: Scene3D, options: EvaluateScene3DOptions): EvaluatedScene3DState {
  const clampedMs = Number.isFinite(options.sourceTimeMs) ? Math.min(scene.durationMs, Math.max(0, options.sourceTimeMs)) : 0;
  const tick = sourceTimeMsToTick(clampedMs, scene.durationMs);
  const environment: EvaluatedScene3DEnvironment = {
    background: scene.environment?.background ?? null,
    exposure: scene.environment?.exposure ?? 1,
    toneMapping: scene.environment?.toneMapping ?? 'aces',
  };
  const camera: EvaluatedScene3DCamera = { ...scene.camera, position: [...scene.camera.position], target: [...scene.camera.target], up: scene.camera.up ? [...scene.camera.up] : [0, 1, 0], rollDeg: scene.camera.rollDeg ?? 0 };
  const lights = scene.lights.map((l) => ({ ...l, ...(l.position ? { position: [...l.position] as Vec3 } : {}), ...(l.target ? { target: [...l.target] as Vec3 } : {}) }));
  const materials = scene.materials.map((m) => ({ ...m }));
  const nodes: EvaluatedScene3DNode[] = scene.nodes.map((n) => {
    const base = { ...n, visible: n.visible ?? true, position: [...n.position] as Vec3, rotation: [...n.rotation] as Vec3, quat: n.quat ? normalizeQuat(n.quat) : eulerXYZDegToQuat(n.rotation), scale: [...n.scale] as Vec3 };
    if (base.kind === 'primitive' && base.size) base.size = [...base.size];
    if (base.kind === 'instanced-particles') base.spread = [...base.spread];
    return base.kind === 'glb' ? { ...base, glbClipTimeSec: 0 } : base;
  });

  const ctx: EvalTargets = {
    camera,
    lights: new Map(lights.map((l) => [l.id, l])),
    materials: new Map(materials.map((m) => [m.id, m])),
    nodes: new Map(nodes.map((n) => [n.id, n])),
  };
  if (scene.paramBindings && options.params) {
    for (const b of scene.paramBindings) {
      if (Object.prototype.hasOwnProperty.call(options.params, b.paramKey) && options.params[b.paramKey] !== undefined) {
        assignTargetProp(b.targetKind, b.targetId, b.property, options.params[b.paramKey], ctx);
      }
    }
  }
  for (const ch of scene.channels) evaluateChannel(ch, tick, ctx);
  applyAudioModulation(scene.audioBinding, options.audioAmplitude, ctx);

  for (const node of nodes) {
    if (node.kind === 'glb') {
      const dur = options.glbClipDurationsSec?.[node.id] ?? options.glbClipDurationsSec?.[node.modelAssetKey];
      node.glbClipTimeSec = node.clipIndex === null ? 0 : computeGlbClipTimeSec(clampedMs, scene.durationMs, node.clipMode, node.clipSpeed, dur);
    }
  }
  return { tick, sourceTimeMs: clampedMs, environment, camera, lights, materials, nodes };
}
