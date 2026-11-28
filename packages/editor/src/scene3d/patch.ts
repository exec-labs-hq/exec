import {
  SCENE3D_TICKS, type Scene3D, type Scene3DCamera, type Scene3DChannel, type Scene3DCue,
  type Scene3DEnvironment, type Scene3DKeyframe, type Scene3DKeyframeValue,
  type Scene3DLight, type Scene3DMaterial, type Scene3DNode, type Scene3DPatchOp, type Vec3,
} from './types.js';

const CAMERA_SCALAR_KEYS = ['kind', 'fovDeg', 'orthoHeight', 'near', 'far', 'rollDeg'] as const;
const MATERIAL_KEYS = [
  'name', 'preset', 'color', 'opacity', 'roughness', 'metalness',
  'emissive', 'emissiveIntensity', 'textureAssetKey', 'doubleSided',
] as const;
const LIGHT_SCALAR_KEYS = ['name', 'kind', 'color', 'groundColor', 'intensity', 'angleDeg', 'penumbra', 'distance'] as const;

function clampTick(at: number): number {
  if (!Number.isFinite(at)) return 0;
  return Math.min(SCENE3D_TICKS, Math.max(0, Math.round(at)));
}

function cloneVec3(v: Vec3): Vec3 {
  return [v[0], v[1], v[2]];
}

function copyDefined<T extends object, K extends keyof T>(target: T, patch: Partial<Pick<T, K>>, keys: readonly K[]): void {
  for (const key of keys) {
    const value = patch[key];
    if (value !== undefined) target[key] = value;
  }
}

function cloneKeyframeValue(value: Scene3DKeyframeValue): Scene3DKeyframeValue {
  if (Array.isArray(value)) {
    return value.length === 4 ? [value[0], value[1], value[2], value[3]] : cloneVec3(value);
  }
  return value;
}

function cloneNode(node: Scene3DNode): Scene3DNode {
  const base = {
    ...node,
    position: cloneVec3(node.position),
    rotation: cloneVec3(node.rotation),
    ...(node.quat ? { quat: [node.quat[0], node.quat[1], node.quat[2], node.quat[3]] as [number, number, number, number] } : {}),
    scale: cloneVec3(node.scale),
  };
  if (base.kind === 'primitive' && base.size) base.size = cloneVec3(base.size);
  if (base.kind === 'instanced-particles') base.spread = cloneVec3(base.spread);
  return base;
}

function cloneScene(scene: Scene3D): Scene3D {
  const cloned: Scene3D = {
    version: scene.version,
    rendererAbi: scene.rendererAbi,
    durationMs: scene.durationMs,
    seed: scene.seed,
    camera: {
      ...scene.camera,
      position: cloneVec3(scene.camera.position),
      target: cloneVec3(scene.camera.target),
      ...(scene.camera.up ? { up: cloneVec3(scene.camera.up) } : {}),
    },
    lights: scene.lights.map((l) => ({
      ...l,
      ...(l.position ? { position: cloneVec3(l.position) } : {}),
      ...(l.target ? { target: cloneVec3(l.target) } : {}),
    })),
    materials: scene.materials.map((m) => ({ ...m })),
    nodes: scene.nodes.map(cloneNode),
    channels: scene.channels.map((ch) => ({
      ...ch,
      keyframes: ch.keyframes.map((kf) => ({ at: kf.at, ease: kf.ease, value: cloneKeyframeValue(kf.value) })),
    })),
  };
  if (scene.environment !== undefined) cloned.environment = { ...scene.environment };
  if (scene.paramBindings !== undefined) cloned.paramBindings = scene.paramBindings.map((b) => ({ ...b }));
  if (scene.cues !== undefined) cloned.cues = scene.cues.map((c) => ({ ...c }));
  if (scene.audioBinding !== undefined) cloned.audioBinding = scene.audioBinding === null ? null : { ...scene.audioBinding };
  return cloned;
}

function allocateChannelId(scene: Scene3D, requestedId: string | undefined, targetKind: string, targetId: string, property: string): string {
  const taken = new Set<string>();
  for (const item of [...scene.nodes, ...scene.lights, ...scene.materials, ...scene.channels, ...(scene.cues ?? [])]) {
    taken.add(item.id);
  }
  if (requestedId && requestedId.length > 0 && !taken.has(requestedId)) return requestedId;
  const base = `ch_${targetKind}_${targetId}_${property}`;
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}_${suffix}`)) suffix += 1;
  return `${base}_${suffix}`;
}

function patchNode(node: Scene3DNode, patch: Extract<Scene3DPatchOp, { op: 'set_node' }>['patch']): Scene3DNode {
  const next = cloneNode(node);
  if (patch.name !== undefined) next.name = patch.name;
  if (patch.visible !== undefined) next.visible = patch.visible;
  if (patch.position !== undefined) next.position = cloneVec3(patch.position);
  if (patch.rotation !== undefined) next.rotation = cloneVec3(patch.rotation);
  if ('quat' in patch) {
    if (patch.quat !== undefined) next.quat = [patch.quat[0], patch.quat[1], patch.quat[2], patch.quat[3]];
    else delete next.quat;
  }
  if (patch.scale !== undefined) next.scale = cloneVec3(patch.scale);
  if ('materialId' in patch) {
    if (patch.materialId !== undefined) next.materialId = patch.materialId;
    else delete next.materialId;
  }
  if (next.kind === 'glb' && patch.modelAssetKey !== undefined) next.modelAssetKey = patch.modelAssetKey;
  if (next.kind === 'primitive' && patch.size !== undefined) next.size = cloneVec3(patch.size);
  if (next.kind === 'image-plane') {
    if (patch.width !== undefined) next.width = patch.width;
    if (patch.height !== undefined) next.height = patch.height;
    if (patch.textureAssetKey !== undefined) next.textureAssetKey = patch.textureAssetKey;
  }
  return next;
}

function applySingleOp(scene: Scene3D, op: Scene3DPatchOp): void {
  switch (op.op) {
    case 'set_camera': {
      const next: Scene3DCamera = { ...scene.camera, position: cloneVec3(scene.camera.position), target: cloneVec3(scene.camera.target) };
      if (scene.camera.up) next.up = cloneVec3(scene.camera.up);
      copyDefined(next, op.patch, CAMERA_SCALAR_KEYS);
      if (op.patch.position !== undefined) next.position = cloneVec3(op.patch.position);
      if (op.patch.target !== undefined) next.target = cloneVec3(op.patch.target);
      if (op.patch.up !== undefined) next.up = cloneVec3(op.patch.up);
      scene.camera = next;
      return;
    }
    case 'set_environment': {
      const env: Scene3DEnvironment = { ...(scene.environment ?? {}) };
      if (op.patch.background !== undefined) env.background = op.patch.background;
      if (op.patch.exposure !== undefined) env.exposure = op.patch.exposure;
      if (op.patch.toneMapping !== undefined) env.toneMapping = op.patch.toneMapping;
      scene.environment = env;
      return;
    }
    case 'set_node':
      scene.nodes = scene.nodes.map((n) => (n.id === op.nodeId ? patchNode(n, op.patch) : n));
      return;
    case 'set_material':
      scene.materials = scene.materials.map((m) => {
        if (m.id !== op.materialId) return m;
        const next: Scene3DMaterial = { ...m };
        copyDefined(next, op.patch, MATERIAL_KEYS);
        return next;
      });
      return;
    case 'set_light':
      scene.lights = scene.lights.map((l) => {
        if (l.id !== op.lightId) return l;
        const next: Scene3DLight = { ...l, ...(l.position ? { position: cloneVec3(l.position) } : {}), ...(l.target ? { target: cloneVec3(l.target) } : {}) };
        copyDefined(next, op.patch, LIGHT_SCALAR_KEYS);
        if (op.patch.position !== undefined) next.position = cloneVec3(op.patch.position);
        if (op.patch.target !== undefined) next.target = cloneVec3(op.patch.target);
        return next;
      });
      return;
    case 'upsert_keyframe': {
      const at = clampTick(op.at);
      const nextKf: Scene3DKeyframe = { at, ease: op.ease, value: cloneKeyframeValue(op.value) };
      const idx = scene.channels.findIndex((ch) =>
        (op.channelId !== undefined && ch.id === op.channelId) ||
        (ch.targetKind === op.targetKind && ch.targetId === op.targetId && ch.property === op.property),
      );
      if (idx === -1) {
        const id = allocateChannelId(scene, op.channelId, op.targetKind, op.targetId, op.property);
        const created: Scene3DChannel = { id, targetKind: op.targetKind, targetId: op.targetId, property: op.property, keyframes: [nextKf] };
        scene.channels = [...scene.channels, created];
      } else {
        const keyframes = [...scene.channels[idx]!.keyframes.filter((kf) => kf.at !== at), nextKf].sort((a, b) => a.at - b.at);
        scene.channels = scene.channels.map((ch, i) => (i === idx ? { ...ch, keyframes } : ch));
      }
      return;
    }
    case 'move_keyframe': {
      const fromAt = clampTick(op.fromAt);
      const toAt = clampTick(op.toAt);
      const idx = fromAt === toAt ? -1 : scene.channels.findIndex((ch) => ch.id === op.channelId);
      const sourceKf = idx === -1 ? undefined : scene.channels[idx]!.keyframes.find((kf) => kf.at === fromAt);
      if (!sourceKf) return;
      const moved: Scene3DKeyframe = { at: toAt, ease: sourceKf.ease, value: cloneKeyframeValue(sourceKf.value) };
      const keyframes = [...scene.channels[idx]!.keyframes.filter((kf) => kf.at !== fromAt && kf.at !== toAt), moved].sort((a, b) => a.at - b.at);
      scene.channels = scene.channels.map((item, i) => (i === idx ? { ...item, keyframes } : item));
      return;
    }
    case 'delete_keyframe': {
      const at = clampTick(op.at);
      const idx = scene.channels.findIndex((ch) => ch.id === op.channelId);
      if (idx === -1) return;
      const keyframes = scene.channels[idx]!.keyframes.filter((kf) => kf.at !== at);
      if (keyframes.length === scene.channels[idx]!.keyframes.length) return;
      scene.channels = keyframes.length === 0
        ? scene.channels.filter((_, i) => i !== idx)
        : scene.channels.map((item, i) => (i === idx ? { ...item, keyframes } : item));
      return;
    }
    case 'upsert_cue': {
      const cue: Scene3DCue = { id: op.id, name: op.name, atTick: clampTick(op.atTick) };
      scene.cues = [...(scene.cues ?? []).filter((c) => c.id !== op.id), cue].sort((a, b) => a.atTick - b.atTick || a.id.localeCompare(b.id));
      return;
    }
    case 'delete_cue':
      if (scene.cues) scene.cues = scene.cues.filter((c) => c.id !== op.id);
      return;
    case 'set_audio_binding':
      scene.audioBinding = op.binding === null ? null : { ...op.binding };
      return;
  }
}

export function applyScene3DPatch(scene: Scene3D, ops: readonly Scene3DPatchOp[]): Scene3D {
  const next = cloneScene(scene);
  for (const op of ops) applySingleOp(next, op);
  return next;
}
