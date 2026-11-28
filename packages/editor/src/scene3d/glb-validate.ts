import { checkNodeGraph } from './glb-graph.js';
import { checkReferences, type GlbAccessor, type GlbView } from './glb-refs.js';
import { MAX_AGGREGATE_GPU_BYTES, MAX_GLB_BYTES, MAX_GLB_JSON_BYTES } from './types.js';

export interface GlbValidationSummary {
  byteLength: number;
  vertices: number;
  triangles: number;
  drawCalls: number;
  textures: number;
  estimatedGpuBytes: number;
  animationCount: number;
}

export type GlbValidationResult =
  | { ok: true; summary: GlbValidationSummary }
  | { ok: false; code: string; message: string };

const GLB_MAGIC = 0x46546c67;
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;
const COMP_BYTES: Readonly<Record<number, number>> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_COUNTS: Readonly<Record<string, number>> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNonNegInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

interface FatalTextDecoder { decode(input?: Uint8Array): string }
type FatalDecoderCtor = new (label?: string, options?: { fatal?: boolean }) => FatalTextDecoder;
// ES2023 lib omits TextDecoder; resolve constructor from runtime globalThis.
const g: unknown = globalThis;
const TextDecoderCtor: FatalDecoderCtor | undefined =
  isObj(g) && typeof g.TextDecoder === 'function' ? (g.TextDecoder as FatalDecoderCtor) : undefined;

function decodeUtf8Fatal(slice: Uint8Array): string | null {
  if (!TextDecoderCtor) return null;
  try { return new TextDecoderCtor('utf-8', { fatal: true }).decode(slice); } catch { return null; }
}

export function validateGlbBytes(bytes: Uint8Array): GlbValidationResult {
  const fail = (code: string, message: string): GlbValidationResult => ({ ok: false, code, message });
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 20 || bytes.byteLength > MAX_GLB_BYTES) {
    return fail('glb_size', `GLB byteLength must be between 20 and ${MAX_GLB_BYTES}.`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC) return fail('glb_magic', 'Invalid glTF binary magic header.');
  if (view.getUint32(4, true) !== GLB_VERSION) return fail('glb_version', 'GLB version must equal 2.');
  if (view.getUint32(8, true) !== bytes.byteLength) return fail('glb_length', 'GLB header length mismatch.');

  const jsonLen = view.getUint32(12, true);
  if (view.getUint32(16, true) !== CHUNK_JSON) return fail('glb_json_chunk', 'First GLB chunk must be JSON.');
  if (jsonLen === 0 || jsonLen % 4 !== 0 || jsonLen > MAX_GLB_JSON_BYTES || 20 + jsonLen > bytes.byteLength) {
    return fail('glb_json_size', 'GLB JSON chunk length is out of bounds.');
  }
  const jsonText = decodeUtf8Fatal(bytes.subarray(20, 20 + jsonLen));
  if (jsonText === null || jsonText.includes('\0')) return fail('glb_utf8', 'GLB JSON chunk contains invalid UTF-8.');

  let gltf: unknown;
  try { gltf = JSON.parse(jsonText); } catch { return fail('glb_json_parse', 'Malformed JSON in GLB header.'); }
  if (!isObj(gltf)) return fail('glb_json_root', 'GLB JSON root must be an object.');
  if (!isObj(gltf.asset) || gltf.asset.version !== '2.0') return fail('glb_asset_version', 'glTF asset.version must equal "2.0".');

  let binChunk: Uint8Array | null = null;
  const binOffset = 20 + jsonLen;
  if (binOffset < bytes.byteLength) {
    if (binOffset + 8 > bytes.byteLength) return fail('glb_bin_header', 'Truncated BIN chunk header.');
    const binLen = view.getUint32(binOffset, true);
    if (view.getUint32(binOffset + 4, true) !== CHUNK_BIN) return fail('glb_chunk_type', 'Unexpected second chunk type.');
    if (binOffset + 8 + binLen > bytes.byteLength) return fail('glb_bin_bounds', 'BIN chunk exceeds file size.');
    if (binOffset + 8 + binLen !== bytes.byteLength) return fail('glb_extra_chunk', 'Extra trailing GLB chunks are disallowed.');
    binChunk = bytes.subarray(binOffset + 8, binOffset + 8 + binLen);
  }

  if ((gltf.extensionsUsed !== undefined && (!Array.isArray(gltf.extensionsUsed) || gltf.extensionsUsed.length > 0)) ||
      (gltf.extensionsRequired !== undefined && (!Array.isArray(gltf.extensionsRequired) || gltf.extensionsRequired.length > 0))) {
    return fail('glb_extensions', 'glTF extensions are disallowed in motion3d-v1.');
  }

  const buffers = gltf.buffers === undefined ? [] : Array.isArray(gltf.buffers) ? gltf.buffers : null;
  if (!buffers || buffers.length > 1) return fail('glb_buffers', 'GLB may declare at most one embedded buffer.');
  const bufLengths: number[] = [];
  for (const buf of buffers) {
    if (!isObj(buf) || 'uri' in buf) return fail('glb_external_uri', 'External buffer URIs are disallowed.');
    if (!isNonNegInt(buf.byteLength) || !binChunk || buf.byteLength > binChunk.byteLength) return fail('glb_buffer_bounds', 'Buffer byteLength exceeds BIN chunk.');
    bufLengths.push(buf.byteLength);
  }

  const rawViews = gltf.bufferViews === undefined ? [] : Array.isArray(gltf.bufferViews) ? gltf.bufferViews : null;
  if (!rawViews) return fail('glb_buffer_views', 'bufferViews must be an array.');
  const views: Array<GlbView & { byteStride?: number }> = [];
  for (const bv of rawViews) {
    if (!isObj(bv) || !isNonNegInt(bv.buffer) || bv.buffer >= bufLengths.length) return fail('glb_buffer_view', 'Invalid bufferView.buffer.');
    const byteOffset = bv.byteOffset === undefined ? 0 : bv.byteOffset;
    if (!isNonNegInt(byteOffset) || !isNonNegInt(bv.byteLength) || byteOffset + bv.byteLength > (bufLengths[bv.buffer] ?? 0)) {
      return fail('glb_buffer_view_bounds', 'bufferView range exceeds buffer.');
    }
    if (bv.byteStride !== undefined && (!isNonNegInt(bv.byteStride) || bv.byteStride < 4 || bv.byteStride > 252 || bv.byteStride % 4 !== 0)) return fail('glb_buffer_stride', 'Invalid bufferView.byteStride.');
    views.push({ byteOffset, byteLength: bv.byteLength, ...(bv.byteStride !== undefined ? { byteStride: bv.byteStride as number } : {}) });
  }

  const rawAccessors = gltf.accessors === undefined ? [] : Array.isArray(gltf.accessors) ? gltf.accessors : null;
  if (!rawAccessors) return fail('glb_accessors', 'accessors must be an array.');
  const accessors: GlbAccessor[] = [];
  let accessorBytes = 0;
  for (const acc of rawAccessors) {
    if (!isObj(acc) || typeof acc.componentType !== 'number' || typeof acc.type !== 'string' || !isNonNegInt(acc.count)) return fail('glb_accessor', 'Malformed accessor definition.');
    if (acc.sparse !== undefined) return fail('glb_accessor_sparse', 'Sparse accessors are disallowed in motion3d-v1.');
    const compBytes = COMP_BYTES[acc.componentType], typeCount = TYPE_COUNTS[acc.type];
    if (!compBytes || !typeCount) return fail('glb_accessor_type', 'Unsupported accessor componentType or type.');
    const elemBytes = compBytes * typeCount, byteOffset = acc.byteOffset === undefined ? 0 : acc.byteOffset;
    if (!isNonNegInt(byteOffset)) return fail('glb_accessor_offset', 'Invalid accessor.byteOffset.');
    accessorBytes += acc.count * elemBytes;
    if (accessorBytes > MAX_AGGREGATE_GPU_BYTES) return fail('glb_gpu_budget', `Accessor bytes exceed ${MAX_AGGREGATE_GPU_BYTES}.`);
    if (acc.bufferView !== undefined) {
      if (!isNonNegInt(acc.bufferView) || acc.bufferView >= views.length) return fail('glb_accessor_view', 'Accessor bufferView out of range.');
      const bv = views[acc.bufferView]!;
      const stride = bv.byteStride ?? elemBytes;
      if (stride < elemBytes || stride % compBytes !== 0) return fail('glb_accessor_stride', 'Accessor stride is smaller than or misaligned with the element.');
      if ((bv.byteOffset + byteOffset) % compBytes !== 0) return fail('glb_accessor_alignment', 'Accessor offset is not aligned to its component size.');
      const needed = acc.count === 0 ? byteOffset : byteOffset + (acc.count - 1) * stride + elemBytes;
      if (needed > bv.byteLength) return fail('glb_accessor_bounds', 'Accessor exceeds bufferView bounds.');
    }
    accessors.push({ count: acc.count, componentType: acc.componentType, type: acc.type });
  }

  const rawMeshes = gltf.meshes === undefined ? [] : Array.isArray(gltf.meshes) ? gltf.meshes : null;
  const rawNodes = gltf.nodes === undefined ? [] : Array.isArray(gltf.nodes) ? gltf.nodes : null;
  if (!rawMeshes || !rawNodes || !rawNodes.every(isObj)) return fail('glb_graph', 'meshes and nodes must be arrays of objects.');
  const graph = checkNodeGraph(rawNodes, rawMeshes.length);
  if (!graph.ok) return fail(graph.code, graph.message);

  const refs = checkReferences({ gltf, accessors, views, nodes: rawNodes, meshRefs: graph.meshRefs, bin: binChunk });
  if (!refs.ok) return fail(refs.code, refs.message);
  const estimatedGpuBytes = accessorBytes + refs.textureGpuBytes;
  if (estimatedGpuBytes > MAX_AGGREGATE_GPU_BYTES) return fail('glb_gpu_budget', `Estimated GPU footprint (${estimatedGpuBytes}) exceeds ${MAX_AGGREGATE_GPU_BYTES}.`);
  return {
    ok: true,
    summary: {
      byteLength: bytes.byteLength, vertices: refs.vertices, triangles: refs.triangles, drawCalls: refs.drawCalls,
      textures: refs.textures, estimatedGpuBytes, animationCount: refs.animationCount,
    },
  };
}
