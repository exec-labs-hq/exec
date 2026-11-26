import { MAX_SCENE_KEYS, MAX_SCENE_LAYERS, SCENE_EASES, SCENE_IMAGE_EXTENSIONS, SCENE_TICKS, type MotionScene } from './scene.js';

const ID = /^[a-z][a-z0-9_-]{0,47}$/;
const HEX = /^#[0-9a-f]{6}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function numberIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function intIn(value: unknown, min: number, max: number): value is number {
  return numberIn(value, min, max) && Number.isInteger(value);
}

function id(value: unknown): value is string {
  return typeof value === 'string' && ID.test(value);
}

function onlyKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(record).every((key) => keys.includes(key));
}

function isSceneKeyframe(value: unknown, previous: number): value is { at: number } {
  return isRecord(value) && onlyKeys(value, ['at', 'x', 'y', 'rotation', 'scale', 'opacity', 'ease'])
    && intIn(value.at, previous + 1, SCENE_TICKS)
    && numberIn(value.x, -16384, 16384) && numberIn(value.y, -16384, 16384)
    && numberIn(value.rotation, -3600, 3600) && numberIn(value.scale, 0.01, 20)
    && numberIn(value.opacity, 0, 1) && SCENE_EASES.some((ease) => ease === value.ease);
}

function validLayer(record: Record<string, unknown>, anchors: Set<string>): boolean {
  const common = ['id', 'kind', 'name', 'x', 'y', 'width', 'height', 'origin', 'start', 'end', 'keyframes'];
  if (record.kind === 'element') {
    if (!onlyKeys(record, [...common, 'anchor', 'textParams']) || !id(record.anchor) || anchors.has(record.anchor)) return false;
    anchors.add(record.anchor);
    const params = record.textParams;
    return params === undefined || (Array.isArray(params) && params.length <= 8 && params.every(id) && new Set(params).size === params.length);
  }
  if (record.kind === 'image') {
    const { source } = record;
    return onlyKeys(record, [...common, 'source']) && isRecord(source) && onlyKeys(source, ['hash', 'ext'])
      && typeof source.hash === 'string' && /^[a-f0-9]{40}$/.test(source.hash)
      && typeof source.ext === 'string' && SCENE_IMAGE_EXTENSIONS.has(source.ext);
  }
  if (typeof record.color !== 'string' || !HEX.test(record.color)) return false;
  if (record.kind === 'shape') return onlyKeys(record, [...common, 'color']);
  return record.kind === 'text' && onlyKeys(record, [...common, 'color', 'text', 'fontSize'])
    && typeof record.text === 'string' && record.text.length <= 512 && numberIn(record.fontSize, 6, 512);
}

export function isMotionScene(value: unknown): value is MotionScene {
  if (!isRecord(value) || !onlyKeys(value, ['revision', 'width', 'height', 'layers'])
    || !intIn(value.revision, 1, Number.MAX_SAFE_INTEGER) || !intIn(value.width, 1, 4096)
    || !intIn(value.height, 1, 4096) || !Array.isArray(value.layers) || value.layers.length > MAX_SCENE_LAYERS) return false;
  const ids = new Set<string>();
  const anchors = new Set<string>();
  for (const layer of value.layers) {
    if (!isRecord(layer) || !id(layer.id) || ids.has(layer.id)
      || typeof layer.name !== 'string' || !layer.name.trim() || layer.name.length > 128
      || !numberIn(layer.x, -8192, 8192) || !numberIn(layer.y, -8192, 8192)
      || !numberIn(layer.width, 1, 8192) || !numberIn(layer.height, 1, 8192)
      || (layer.origin !== undefined && layer.origin !== 'center' && layer.origin !== 'top-left')
      || !intIn(layer.start, 0, SCENE_TICKS - 1) || !intIn(layer.end, layer.start + 1, SCENE_TICKS)
      || !Array.isArray(layer.keyframes) || layer.keyframes.length === 0 || layer.keyframes.length > MAX_SCENE_KEYS
      || layer.keyframes[0]?.at !== 0 || !validLayer(layer, anchors)) return false;
    let previous = -1;
    for (const key of layer.keyframes) {
      if (!isSceneKeyframe(key, previous)) return false;
      previous = key.at;
    }
    ids.add(layer.id);
  }
  return true;
}
