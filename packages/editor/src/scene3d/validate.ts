import { canonicalJson } from '../model/plan.js';
import type { MotionBeat } from '../model/types.js';
import {
  MAX_DRAW_CALLS, MAX_SCENE3D_CHANNELS, MAX_SCENE3D_CUES, MAX_SCENE3D_DURATION_MS, MAX_SCENE3D_INSTANCES,
  MAX_SCENE3D_KEYFRAMES, MAX_SCENE3D_LIGHTS, MAX_SCENE3D_MATERIALS, MAX_SCENE3D_NODE_DEPTH, MAX_SCENE3D_NODES,
  MAX_SCENE3D_PARAM_BINDINGS, MAX_SCENE3D_SEED, MAX_SCENE3D_SOURCE_BYTES, MIN_SCENE3D_DURATION_MS,
  MOTION3D_RENDERER_ABI, SCENE3D_SCHEMA_VERSION, SCENE3D_TICKS, type Quat4, type Scene3D, type Scene3DTargetKind, type Vec3,
} from './types.js';

export interface Scene3DValidationError { code: string; path: string; message: string }
export type Scene3DValidationResult = { ok: true; scene: Scene3D } | { ok: false; errors: Scene3DValidationError[] };
export interface Scene3DCueBeat extends MotionBeat { endMs: number }

type KeySet = Readonly<Record<string, true>>;
const ks = (spec: string): KeySet => {
  const out: Record<string, true> = {};
  for (const k of spec.split(' ')) if (k) out[k] = true;
  return out;
};

const ID_RE = /^[A-Za-z0-9_.-]{1,64}$/u;
const NB = 'id name parentId visible position rotation quat scale materialId kind';
const ROOT_KEYS = ks('version rendererAbi durationMs seed environment camera lights materials nodes channels paramBindings cues audioBinding');
const ENV_KEYS = ks('background exposure toneMapping'), CAM_KEYS = ks('kind fovDeg orthoHeight near far position target up rollDeg');
const LIGHT_KEYS = ks('id name kind color groundColor intensity position target angleDeg penumbra distance');
const MAT_KEYS = ks('id name preset color opacity roughness metalness emissive emissiveIntensity textureAssetKey doubleSided');
const NODE_KEYS: Readonly<Record<string, KeySet>> = {
  primitive: ks(`${NB} shape size`), group: ks(NB), 'image-plane': ks(`${NB} textureAssetKey width height`),
  'instanced-particles': ks(`${NB} shape count spread instanceScale seedOffset`), glb: ks(`${NB} modelAssetKey clipIndex clipMode clipSpeed`),
};
const CHANNEL_KEYS = ks('id targetKind targetId property keyframes'), KF_KEYS = ks('at ease value'), BINDING_KEYS = ks('paramKey targetKind targetId property'), CUE_KEYS = ks('id name atTick');
const AUDIO_KEYS = ks('clipId mode required analyzerVersion smoothingFrames gain targetKind targetId property min max');
const EASES = ks('linear ease-in ease-out ease-in-out step'), LIGHT_KINDS = ks('ambient hemisphere directional point spot'), MAT_PRESETS = ks('standard matte glossy metallic glass unlit');
const PRIM_SHAPES = ks('box sphere cylinder plane torus rounded-card'), PARTICLE_SHAPES = ks('sphere box plane'), CLIP_MODES = ks('clamp loop pingpong');
const AUDIO_PROPS: Record<Scene3DTargetKind, KeySet> = { node: ks('scaleUniform positionY'), material: ks('emissiveIntensity'), light: ks('intensity'), camera: ks('fovDelta positionY') };
const CHANNEL_PROPS: Record<Scene3DTargetKind, KeySet> = { camera: ks('position target fovDeg orthoHeight rollDeg'), node: ks('position rotation quat scale visible'), light: ks('intensity position color'), material: ks('opacity roughness metalness emissiveIntensity color') };

/** Strict token check for identifiers and asset keys: no URLs, paths, or control characters. */
function hasUnsafeToken(s: string): boolean {
  const l = s.toLowerCase();
  return l.includes('http:') || l.includes('https:') || l.includes('javascript:') || l.includes('data:') || l.includes('<script') || s.includes('/') || s.includes('\\') || s.includes('..') || s.includes('\0');
}
/** Label check: human text may contain ":" and "/", but never script, URL, data-URL or NUL content. */
function hasUnsafeLabel(s: string): boolean {
  return /javascript:|<script|https?:\/\/|data:[a-z]+\/[a-z]/i.test(s) || s.includes('\0');
}
const isIdentifierKey = (k: string): boolean => /(?:Id|Key|id|key)$/.test(k);
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const isSafeId = (v: unknown): v is string => typeof v === 'string' && ID_RE.test(v) && !hasUnsafeToken(v);
const isSafeText = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 128 && !hasUnsafeLabel(v);
const isSafeColor = (v: unknown): v is string => typeof v === 'string' && HEX_COLOR_RE.test(v);
const isNum = (v: unknown, min = -Infinity, max = Infinity): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const isInt = (v: unknown, min = 0, max = Infinity): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const isEnum = (v: unknown, set: KeySet): v is string => typeof v === 'string' && Object.hasOwn(set, v);
const isVec3 = (v: unknown, pos = false, nonNeg = false): v is Vec3 =>
  Array.isArray(v) && v.length === 3 && v.every((n) => isNum(n) && (!pos || n > 0) && (!nonNeg || n >= 0));
function isUnitableQuat(v: unknown): v is Quat4 {
  if (!Array.isArray(v) || v.length !== 4 || !v.every((n) => isNum(n))) return false;
  const [x, y, z, w] = v as Quat4;
  return x * x + y * y + z * z + w * w > 1e-12;
}
function checkObj(v: unknown, allowed: KeySet, path: string, errs: Scene3DValidationError[]): v is Record<string, unknown> {
  const proto = typeof v === 'object' && v !== null && !Array.isArray(v) ? Object.getPrototypeOf(v) : undefined;
  if (proto !== Object.prototype && proto !== null) { errs.push({ code: 'type', path, message: `${path} must be a plain object.` }); return false; }
  const rec = v as Record<string, unknown>;
  for (const k of Object.keys(rec)) {
    const desc = Object.getOwnPropertyDescriptor(rec, k);
    if (!desc || !('value' in desc)) errs.push({ code: 'unsafe_property', path: `${path}.${k}`, message: `Accessor disallowed at ${path}.${k}.` });
    else if (typeof desc.value === 'string' && (isIdentifierKey(k) ? hasUnsafeToken(desc.value) : hasUnsafeLabel(desc.value))) errs.push({ code: 'unsafe_string', path: `${path}.${k}`, message: `Forbidden token in ${path}.${k}.` });
    if (!Object.hasOwn(allowed, k)) errs.push({ code: 'unknown_key', path: `${path}.${k}`, message: `Unknown key "${k}" at ${path}.` });
  }
  return true;
}
function checkKfVal(kind: Scene3DTargetKind, prop: string, val: unknown): boolean {
  if (prop === 'position' || prop === 'target' || prop === 'rotation') return isVec3(val);
  if (prop === 'scale') return isVec3(val, true);
  if (prop === 'quat') return isUnitableQuat(val);
  if (prop === 'visible') return typeof val === 'boolean';
  if (prop === 'color') return isSafeColor(val);
  if (kind === 'camera') return prop === 'fovDeg' ? isNum(val, 5, 140) : prop === 'orthoHeight' ? isNum(val, 0.1, 1000) : prop === 'rollDeg' && isNum(val, -360, 360);
  if (kind === 'light') return prop === 'intensity' && isNum(val, 0, 20);
  return kind === 'material' && (prop === 'emissiveIntensity' ? isNum(val, 0, 10) : (prop === 'opacity' || prop === 'roughness' || prop === 'metalness') && isNum(val, 0, 1));
}

export function validateScene3D(raw: unknown): Scene3DValidationResult {
  const errs: Scene3DValidationError[] = [];
  const push = (code: string, path: string, message: string) => { errs.push({ code, path, message }); };
  const req = (ok: boolean, code: string, path: string, msg: string) => { if (!ok) push(code, path, msg); };
  if (!checkObj(raw, ROOT_KEYS, '$', errs)) return { ok: false, errors: errs };
  req(raw.version === SCENE3D_SCHEMA_VERSION, 'version', '$.version', 'Scene3D version must equal 1.');
  req(raw.rendererAbi === MOTION3D_RENDERER_ABI, 'abi', '$.rendererAbi', 'Scene3D rendererAbi must equal "motion3d-v1".');
  req(isNum(raw.durationMs, MIN_SCENE3D_DURATION_MS, MAX_SCENE3D_DURATION_MS) && isInt(raw.seed, 0, MAX_SCENE3D_SEED), 'range', '$', 'durationMs or seed out of range.');
  if (raw.environment !== undefined && checkObj(raw.environment, ENV_KEYS, '$.environment', errs)) {
    const e = raw.environment;
    req((e.background === undefined || e.background === null || isSafeColor(e.background)) && (e.exposure === undefined || isNum(e.exposure, 0.1, 5)) && (e.toneMapping === undefined || e.toneMapping === 'aces' || e.toneMapping === 'none'), 'environment', '$.environment', 'Invalid environment.');
  }
  if (checkObj(raw.camera, CAM_KEYS, '$.camera', errs)) {
    const c = raw.camera;
    req(c.kind === 'perspective' || c.kind === 'orthographic', 'enum', '$.camera.kind', 'Invalid camera kind.');
    req(isNum(c.fovDeg, 5, 140) && (c.orthoHeight === undefined || isNum(c.orthoHeight, 0.1, 1000)), 'range', '$.camera.fovDeg', 'Invalid camera FOV/orthoHeight.');
    req(isNum(c.near, 0.01, 100) && isNum(c.far, 0.01, 10_000) && c.far > c.near, 'camera', '$.camera.far', 'Camera near/far invalid.');
    if (isVec3(c.position) && isVec3(c.target)) {
      const dx = c.position[0] - c.target[0], dy = c.position[1] - c.target[1], dz = c.position[2] - c.target[2];
      req(dx * dx + dy * dy + dz * dz > 1e-12, 'camera', '$.camera.target', 'Camera position and target must not coincide.');
    } else {
      push('vec3', '$.camera.position', 'Invalid camera position or target.');
    }
    req(c.up === undefined || (isVec3(c.up) && c.up[0] * c.up[0] + c.up[1] * c.up[1] + c.up[2] * c.up[2] > 1e-12), 'vec3', '$.camera.up', 'Invalid camera up.');
    req(c.rollDeg === undefined || isNum(c.rollDeg, -360, 360), 'range', '$.camera.rollDeg', 'Invalid rollDeg.');
  }

  const seenIds = new Set<string>(), lightIds = new Set<string>(), matIds = new Set<string>();
  const nodeKinds = new Map<string, string>(), nodeParents = new Map<string, string | null>();
  const claimId = (id: unknown, path: string, bucket?: Set<string>): id is string => {
    if (!isSafeId(id) || seenIds.has(id)) { push(isSafeId(id) ? 'duplicate_id' : 'id', path, `Invalid or duplicate id at ${path}.`); return false; }
    seenIds.add(id); bucket?.add(id); return true;
  };

  if (!Array.isArray(raw.lights) || raw.lights.length > MAX_SCENE3D_LIGHTS) push('limits', '$.lights', 'Invalid lights.');
  else raw.lights.forEach((l, i) => {
    const p = `$.lights[${i}]`;
    if (!checkObj(l, LIGHT_KEYS, p, errs)) return;
    claimId(l.id, `${p}.id`, lightIds);
    req(isSafeText(l.name) && isEnum(l.kind, LIGHT_KINDS) && isSafeColor(l.color), 'light', p, 'Invalid light metadata.');
    req(l.groundColor === undefined || isSafeColor(l.groundColor), 'color', `${p}.groundColor`, 'Invalid groundColor.');
    req(isNum(l.intensity, 0, 20) && (l.distance === undefined || isNum(l.distance, 0)), 'range', `${p}.intensity`, 'Invalid light intensity/distance.');
    req((l.position === undefined || isVec3(l.position)) && (l.target === undefined || isVec3(l.target)), 'vec3', p, 'Invalid light vectors.');
    req((l.angleDeg === undefined || isNum(l.angleDeg, 1, 90)) && (l.penumbra === undefined || isNum(l.penumbra, 0, 1)), 'range', p, 'Invalid spot params.');
  });

  if (!Array.isArray(raw.materials) || raw.materials.length > MAX_SCENE3D_MATERIALS) push('limits', '$.materials', 'Invalid materials.');
  else raw.materials.forEach((m, i) => {
    const p = `$.materials[${i}]`;
    if (!checkObj(m, MAT_KEYS, p, errs)) return;
    claimId(m.id, `${p}.id`, matIds);
    req(isSafeText(m.name) && isEnum(m.preset, MAT_PRESETS) && isSafeColor(m.color), 'material', p, 'Invalid material metadata.');
    req(isNum(m.opacity, 0, 1) && isNum(m.roughness, 0, 1) && isNum(m.metalness, 0, 1), 'range', p, 'Invalid PBR factors.');
    req((m.emissive === undefined || isSafeColor(m.emissive)) && (m.emissiveIntensity === undefined || isNum(m.emissiveIntensity, 0, 10)), 'color', p, 'Invalid emissive.');
    req((m.textureAssetKey === undefined || isSafeId(m.textureAssetKey)) && (m.doubleSided === undefined || typeof m.doubleSided === 'boolean'), 'material', p, 'Invalid texture/doubleSided.');
  });

  let drawCalls = 0, totalInstances = 0;
  if (!Array.isArray(raw.nodes) || raw.nodes.length > MAX_SCENE3D_NODES) push('limits', '$.nodes', 'Invalid nodes.');
  else raw.nodes.forEach((n, i) => {
    const p = `$.nodes[${i}]`;
    const kind = typeof n === 'object' && n !== null && !Array.isArray(n) && 'kind' in n ? n.kind : undefined;
    const allowed = typeof kind === 'string' && Object.hasOwn(NODE_KEYS, kind) ? NODE_KEYS[kind] : undefined;
    if (!allowed) { push('enum', `${p}.kind`, 'Invalid node kind.'); return; }
    if (!checkObj(n, allowed, p, errs)) return;
    if (claimId(n.id, `${p}.id`)) {
      nodeKinds.set(n.id, kind as string);
      nodeParents.set(n.id, n.parentId === undefined || n.parentId === null ? null : isSafeId(n.parentId) ? n.parentId : '');
    }
    req(isSafeText(n.name) && (n.parentId === undefined || n.parentId === null || isSafeId(n.parentId)), 'id', p, 'Invalid node name/parentId.');
    req((n.visible === undefined || typeof n.visible === 'boolean') && isVec3(n.position) && isVec3(n.rotation), 'vec3', p, 'Invalid node transform.');
    req(n.quat === undefined || isUnitableQuat(n.quat), 'quat', `${p}.quat`, 'quat must be non-zero Quat4.');
    req(isVec3(n.scale, true), 'scale', `${p}.scale`, 'scale must be positive.');
    req(n.materialId === undefined || (isSafeId(n.materialId) && matIds.has(n.materialId)), 'ref', `${p}.materialId`, 'Unknown materialId.');
    if (kind !== 'group') drawCalls += 1;
    if (kind === 'primitive') req(isEnum(n.shape, PRIM_SHAPES) && (n.size === undefined || isVec3(n.size, true)), 'node', p, 'Invalid primitive.');
    else if (kind === 'image-plane') req(isSafeId(n.textureAssetKey) && isNum(n.width) && n.width > 0 && isNum(n.height) && n.height > 0, 'node', p, 'Invalid image-plane.');
    else if (kind === 'instanced-particles') {
      if (!isInt(n.count, 1, MAX_SCENE3D_INSTANCES)) push('range', `${p}.count`, 'Invalid count.'); else totalInstances += n.count;
      req(isEnum(n.shape, PARTICLE_SHAPES) && isVec3(n.spread, false, true) && isNum(n.instanceScale) && n.instanceScale > 0 && (n.seedOffset === undefined || isNum(n.seedOffset)), 'node', p, 'Invalid particles.');
    } else if (kind === 'glb') {
      req(isSafeId(n.modelAssetKey) && (n.clipIndex === undefined || n.clipIndex === null || isInt(n.clipIndex, 0)) && (n.clipMode === undefined || isEnum(n.clipMode, CLIP_MODES)) && (n.clipSpeed === undefined || isNum(n.clipSpeed, 0.1, 4)), 'node', p, 'Invalid glb node.');
    }
  });
  req(drawCalls <= MAX_DRAW_CALLS && totalInstances <= MAX_SCENE3D_INSTANCES, 'limits', '$.nodes', 'Draw calls or instances exceeded.');

  for (const [id, parentId] of nodeParents) {
    let cur: string | null = parentId, depth = 1;
    const chain = new Set<string>([id]);
    while (cur !== null) {
      if (!nodeParents.has(cur) || chain.has(cur)) { push(chain.has(cur) ? 'cycle' : 'ref', '$.nodes', `Invalid parentId chain at "${id}".`); break; }
      chain.add(cur); depth += 1;
      if (depth > MAX_SCENE3D_NODE_DEPTH) { push('depth', '$.nodes', `Node depth exceeds ${MAX_SCENE3D_NODE_DEPTH}.`); break; }
      cur = nodeParents.get(cur) ?? null;
    }
  }

  const checkTarget = (tk: unknown, tid: unknown, path: string): tk is Scene3DTargetKind => {
    if (tk === 'camera') { req(tid === 'camera', 'ref', path, 'camera targetId must equal "camera".'); return tid === 'camera'; }
    const pool = tk === 'node' ? nodeKinds : tk === 'light' ? lightIds : tk === 'material' ? matIds : null;
    if (!pool || typeof tid !== 'string' || !pool.has(tid)) { push(pool ? 'ref' : 'enum', path, 'Invalid target.'); return false; }
    return true;
  };

  const seenCh = new Set<string>();
  if (!Array.isArray(raw.channels) || raw.channels.length > MAX_SCENE3D_CHANNELS) push('limits', '$.channels', 'Invalid channels.');
  else raw.channels.forEach((ch, i) => {
    const p = `$.channels[${i}]`;
    if (!checkObj(ch, CHANNEL_KEYS, p, errs)) return;
    claimId(ch.id, `${p}.id`);
    const propOk = checkTarget(ch.targetKind, ch.targetId, `${p}.targetId`) && isEnum(ch.property, CHANNEL_PROPS[ch.targetKind]);
    req(propOk, 'property', `${p}.property`, 'Invalid channel property.');
    if (propOk) { const sig = `${ch.targetKind}:${String(ch.targetId)}:${ch.property}`; req(!seenCh.has(sig), 'duplicate_channel', p, 'Duplicate channel.'); seenCh.add(sig); }
    if (!Array.isArray(ch.keyframes) || ch.keyframes.length > MAX_SCENE3D_KEYFRAMES) { push('limits', `${p}.keyframes`, 'Invalid keyframes.'); return; }
    let prevAt = -1;
    ch.keyframes.forEach((kf, j) => {
      const kp = `${p}.keyframes[${j}]`;
      if (!checkObj(kf, KF_KEYS, kp, errs)) return;
      if (!isInt(kf.at, 0, SCENE3D_TICKS) || kf.at <= prevAt) push('keyframe_at', `${kp}.at`, 'Invalid keyframe at.'); else prevAt = kf.at;
      req(isEnum(kf.ease, EASES) && (!propOk || checkKfVal(ch.targetKind as Scene3DTargetKind, ch.property as string, kf.value)), 'keyframe_value', kp, 'Invalid keyframe.');
    });
  });

  if (raw.paramBindings !== undefined) {
    if (!Array.isArray(raw.paramBindings) || raw.paramBindings.length > MAX_SCENE3D_PARAM_BINDINGS) push('limits', '$.paramBindings', 'Invalid paramBindings.');
    else raw.paramBindings.forEach((b, i) => {
      const p = `$.paramBindings[${i}]`;
      if (!checkObj(b, BINDING_KEYS, p, errs)) return;
      req(isSafeId(b.paramKey), 'id', `${p}.paramKey`, 'Invalid paramKey.');
      if (!checkTarget(b.targetKind, b.targetId, `${p}.targetId`) || typeof b.property !== 'string') return;
      const nk = b.targetKind === 'node' ? nodeKinds.get(b.targetId as string) : undefined;
      req(Object.hasOwn(CHANNEL_PROPS[b.targetKind], b.property) || (b.property === 'textureAssetKey' && (b.targetKind === 'material' || nk === 'image-plane')) || (b.property === 'modelAssetKey' && nk === 'glb'), 'property', `${p}.property`, 'Invalid binding property.');
    });
  }

  if (raw.cues !== undefined) {
    if (!Array.isArray(raw.cues) || raw.cues.length > MAX_SCENE3D_CUES) push('limits', '$.cues', 'Invalid cues.');
    else raw.cues.forEach((cue, i) => {
      const p = `$.cues[${i}]`;
      if (checkObj(cue, CUE_KEYS, p, errs)) { claimId(cue.id, `${p}.id`); req(isSafeText(cue.name) && isInt(cue.atTick, 0, SCENE3D_TICKS), 'cue', p, 'Invalid cue.'); }
    });
  }

  if (raw.audioBinding !== undefined && raw.audioBinding !== null && checkObj(raw.audioBinding, AUDIO_KEYS, '$.audioBinding', errs)) {
    const a = raw.audioBinding;
    req(isSafeId(a.clipId) && a.mode === 'amplitude' && typeof a.required === 'boolean' && a.analyzerVersion === 'peaks-v1', 'audio', '$.audioBinding', 'Invalid audioBinding.');
    req((a.smoothingFrames === undefined || isInt(a.smoothingFrames, 0, 8)) && (a.gain === undefined || isNum(a.gain, 0, 4)), 'range', '$.audioBinding', 'Invalid smoothing/gain.');
    if (checkTarget(a.targetKind, a.targetId, '$.audioBinding.targetId')) req(isEnum(a.property, AUDIO_PROPS[a.targetKind]), 'property', '$.audioBinding.property', 'Invalid audio property.');
    req(isNum(a.min) && isNum(a.max) && (a.property !== 'scaleUniform' || (a.min > 0 && a.max > 0)), 'range', '$.audioBinding.min', 'Invalid min/max.');
  }

  if (errs.length > 0) return { ok: false, errors: errs };
  // All fields, nested objects, arrays, and bounds have been exhaustively validated above.
  const scene = raw as unknown as Scene3D;
  if (canonicalizeScene3D(scene).length > MAX_SCENE3D_SOURCE_BYTES) return { ok: false, errors: [{ code: 'limits', path: '$', message: 'Canonical Scene3D exceeds 128 KiB.' }] };
  return { ok: true, scene };
}

export function canonicalizeScene3D(scene: Scene3D): string { return canonicalJson(scene); }

/** Asset keys a scene needs; bound `modelAssetKey`/`textureAssetKey` params resolve to the key they currently hold. */
export function scene3dAssetKeys(scene: Scene3D, params?: Readonly<Record<string, string | number | boolean>>): { models: string[]; textures: string[] } {
  const models = new Set<string>(), textures = new Set<string>();
  for (const m of scene.materials) if (m.textureAssetKey) textures.add(m.textureAssetKey);
  for (const n of scene.nodes) if (n.kind === 'glb') models.add(n.modelAssetKey); else if (n.kind === 'image-plane') textures.add(n.textureAssetKey);
  for (const b of scene.paramBindings ?? []) {
    const value = params && Object.hasOwn(params, b.paramKey) ? params[b.paramKey] : undefined;
    if (typeof value !== 'string' || !ID_RE.test(value) || hasUnsafeToken(value)) continue;
    if (b.property === 'modelAssetKey') models.add(value); else if (b.property === 'textureAssetKey') textures.add(value);
  }
  return { models: [...models].sort(), textures: [...textures].sort() };
}

export function scene3dCuesToBeats(scene: Scene3D): Scene3DCueBeat[] {
  if (!scene.cues || scene.cues.length === 0) return [];
  const totalMs = Math.max(1, Math.round(scene.durationMs));
  const sorted = [...scene.cues].sort((a, b) => a.atTick - b.atTick || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return sorted.map((cue, idx) => {
    const startMs = Math.max(0, Math.min(totalMs - 1, Math.round((cue.atTick / SCENE3D_TICKS) * totalMs)));
    const next = sorted[idx + 1];
    const endMs = Math.max(startMs + 1, Math.min(totalMs, next ? Math.round((next.atTick / SCENE3D_TICKS) * totalMs) : totalMs));
    return { id: cue.id, label: cue.name, startMs, durationMs: endMs - startMs, endMs };
  });
}
