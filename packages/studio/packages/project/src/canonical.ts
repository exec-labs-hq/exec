import { createDefaultNode, serializeInstanceOverrideState, type NodeType, type SceneNode } from '@exec-studio/scene-graph';
import { isEqual } from 'es-toolkit/predicate';
import { Map as YMap } from 'yjs';

const derived = new Set(['parentId', 'childIds', 'textPicture', 'derivedLayout',
  'derivedTextGlyphs', 'textPathData', 'textPathBox', 'parents', 'orderKey', 'page']);
const defaults = new Map<NodeType, SceneNode>();
const defaultOverrides = serializeInstanceOverrideState(createDefaultNode(() => '', 'FRAME').instanceOverrides);
const defaultKeyCounts = new WeakMap<object, number>();

function plain(object: object): boolean {
  const prototype = Object.getPrototypeOf(object);
  return prototype === Object.prototype || prototype === null;
}

/** Default trees are immutable; compare JSON without generic cycle bookkeeping. */
function equalDefault(value: unknown, baseline: unknown, depth = 0): boolean {
  if (value === baseline || Object.is(value, baseline)) return true;
  if (value === null || baseline === null || typeof value !== 'object' || typeof baseline !== 'object') return false;
  if (depth > 64) throw new Error('Project values exceed the nesting limit');
  if (Array.isArray(value) && Array.isArray(baseline)) {
    if (value.length !== baseline.length) return false;
    for (let index = 0; index < value.length; index++) {
      if (!equalDefault(value[index], baseline[index], depth + 1)) return false;
    }
    return true;
  }
  if (!plain(value) || !plain(baseline)) return isEqual(value, baseline);
  let expected = defaultKeyCounts.get(baseline);
  if (expected === undefined) {
    expected = Reflect.ownKeys(baseline).filter((key) => Object.prototype.propertyIsEnumerable.call(baseline, key)).length;
    defaultKeyCounts.set(baseline, expected);
  }
  let count = 0;
  for (const key of Reflect.ownKeys(value)) {
    if (!Object.prototype.propertyIsEnumerable.call(value, key)) continue;
    count++;
    if (!Object.hasOwn(baseline, key) || !equalDefault(Reflect.get(value, key), Reflect.get(baseline, key), depth + 1)) return false;
  }
  return count === expected;
}

function normalized(value: unknown, depth = 0): unknown {
  if (depth > 64) throw new Error('Project values exceed the nesting limit');
  if (value instanceof Uint8Array) return { $studioBytes: Buffer.from(value).toString('base64') };
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Project numbers must be finite');
    const rounded = Math.round((value + Number.EPSILON) * 10_000) / 10_000;
    return Object.is(rounded, -0) ? 0 : rounded;
  }
  if (Array.isArray(value)) return value.map((item) => normalized(item, depth + 1));
  if (value !== null && typeof value === 'object') {
    if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
      throw new Error('Project values must be plain JSON or bytes');
    }
    const result: Record<string, unknown> = Object.create(null);
    for (const key of Object.keys(value).sort()) {
      const item = (value as Record<string, unknown>)[key];
      if (item !== undefined) result[key] = normalized(item, depth + 1);
    }
    return result;
  }
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  throw new Error('Project values must be serializable');
}

export function canonicalJSON(value: unknown, pretty = false): string {
  return JSON.stringify(normalized(value), null, pretty ? 2 : undefined);
}

export function preservedManifestFields(
  previous: Record<string, unknown> | undefined,
  knownKeys: ReadonlySet<string>,
): Record<string, unknown> {
  if (!previous) return {};
  const preserved: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(previous)) {
    if (!knownKeys.has(key) && value !== undefined) preserved[key] = value;
  }
  return preserved;
}

export function decodeCanonical(value: unknown, depth = 0): unknown {
  if (depth > 64) throw new Error('Project values exceed the nesting limit');
  if (Array.isArray(value)) return value.map((item) => decodeCanonical(item, depth + 1));
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    if (Object.hasOwn(object, '$studioBytes')) {
      const bytes = object.$studioBytes;
      if (Object.keys(object).length !== 1 || typeof bytes !== 'string' ||
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(bytes)) {
        throw new Error('Invalid project byte encoding');
      }
      return new Uint8Array(Buffer.from(bytes, 'base64'));
    }
    return Object.fromEntries(Object.entries(object).map(([key, item]) =>
      [key, decodeCanonical(item, depth + 1)]));
  }
  return value;
}

/** Tree position is emitted separately; cached renderer fields never reach disk. */
export function nonDefaultFields(node: Pick<SceneNode, 'type'>,
  fields: Iterable<[string, unknown]> = Object.entries(node)): Record<string, unknown> {
  let baseline = defaults.get(node.type);
  if (!baseline) {
    baseline = createDefaultNode(() => '', node.type);
    defaults.set(node.type, baseline);
  }
  const result: Record<string, unknown> = {};
  const consider = (value: unknown, key: string) => {
    if (derived.has(key) || key === 'id' || key === 'type' || key === 'name') return;
    const defaultValue = key === 'instanceOverrides' ? defaultOverrides : Reflect.get(baseline, key);
    if (value !== undefined && value !== defaultValue && !equalDefault(value, defaultValue)) result[key] = value;
  };
  // Y.Map's public visitor avoids allocating an iterator pair for every field.
  if (fields instanceof YMap) fields.forEach(consider);
  else for (const [key, value] of fields) consider(value, key);
  return result;
}
