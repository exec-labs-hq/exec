import { MAX_DECODED_TRIANGLES, MAX_DECODED_VERTICES, MAX_DRAW_CALLS, MAX_TEXTURE_EDGE_PX } from './types.js';
import { parseJpegDimensions, parsePngDimensions } from './glb-image.js';

export interface GlbAccessor { count: number; componentType: number; type: string }
export interface GlbView { byteOffset: number; byteLength: number }
export interface RefContext {
  gltf: Record<string, unknown>;
  accessors: readonly GlbAccessor[];
  views: readonly GlbView[];
  nodes: readonly Record<string, unknown>[];
  meshRefs: readonly number[];
  bin: Uint8Array | null;
}
export type RefResult =
  | { ok: true; vertices: number; triangles: number; drawCalls: number; textures: number; textureGpuBytes: number; animationCount: number }
  | { ok: false; code: string; message: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isIdx = (v: unknown, len: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < len;
const arr = (v: unknown): unknown[] | null => (v === undefined ? [] : Array.isArray(v) ? v : null);
const bad = (code: string, message: string): RefResult => ({ ok: false, code, message });
const INDEX_COMPONENTS = new Set([5121, 5123, 5125]);

export function checkReferences(ctx: RefContext): RefResult {
  const { gltf, accessors, views, nodes, meshRefs, bin } = ctx;
  const meshes = arr(gltf.meshes), images = arr(gltf.images), textures = arr(gltf.textures);
  const materials = arr(gltf.materials), skins = arr(gltf.skins), anims = arr(gltf.animations);
  if (!meshes || !images || !textures || !materials || !skins || !anims) return bad('glb_graph', 'GLB collections must be arrays.');

  let textureGpuBytes = 0;
  for (const img of images) {
    if (!isObj(img) || 'uri' in img) return bad('glb_external_uri', 'External image URIs are disallowed.');
    if (img.mimeType !== 'image/png' && img.mimeType !== 'image/jpeg') return bad('glb_image_mime', 'Embedded image mimeType must be image/png or image/jpeg.');
    if (!isIdx(img.bufferView, views.length) || !bin) return bad('glb_image_view', 'Invalid image bufferView.');
    const bv = views[img.bufferView]!;
    const slice = bin.subarray(bv.byteOffset, bv.byteOffset + bv.byteLength);
    const dims = (img.mimeType === 'image/png' ? parsePngDimensions : parseJpegDimensions)(slice);
    if (!dims || dims.width < 1 || dims.height < 1 || dims.width > MAX_TEXTURE_EDGE_PX || dims.height > MAX_TEXTURE_EDGE_PX) {
      return bad('glb_texture_dimensions', `Embedded image dimensions must be within 1..${MAX_TEXTURE_EDGE_PX}.`);
    }
    textureGpuBytes += Math.ceil((dims.width * dims.height * 16) / 3);
  }
  for (const tex of textures) {
    if (!isObj(tex) || (tex.source !== undefined && !isIdx(tex.source, images.length))) return bad('glb_texture_source', 'Texture source out of range.');
  }
  for (const mat of materials) {
    if (!isObj(mat)) return bad('glb_material', 'Invalid material.');
    const pbr = isObj(mat.pbrMetallicRoughness) ? mat.pbrMetallicRoughness : {};
    for (const slot of [pbr.baseColorTexture, pbr.metallicRoughnessTexture, mat.normalTexture, mat.occlusionTexture, mat.emissiveTexture]) {
      if (slot !== undefined && (!isObj(slot) || !isIdx(slot.index, textures.length))) return bad('glb_material_texture', 'Material texture index out of range.');
    }
  }
  for (const skin of skins) {
    if (!isObj(skin) || !Array.isArray(skin.joints) || !skin.joints.every((j) => isIdx(j, nodes.length))) return bad('glb_skin', 'Skin joints out of range.');
    if (skin.inverseBindMatrices !== undefined && !isIdx(skin.inverseBindMatrices, accessors.length)) return bad('glb_skin', 'Skin inverseBindMatrices out of range.');
    if (skin.skeleton !== undefined && !isIdx(skin.skeleton, nodes.length)) return bad('glb_skin', 'Skin skeleton out of range.');
  }
  for (const node of nodes) {
    if (node.skin !== undefined && !isIdx(node.skin, skins.length)) return bad('glb_skin', 'Node skin index out of range.');
  }
  for (const anim of anims) {
    const samplers = isObj(anim) ? arr(anim.samplers) : null, channels = isObj(anim) ? arr(anim.channels) : null;
    if (!samplers || !channels) return bad('glb_animation', 'Invalid animation.');
    for (const s of samplers) {
      if (!isObj(s) || !isIdx(s.input, accessors.length) || !isIdx(s.output, accessors.length)) return bad('glb_animation', 'Animation sampler accessor out of range.');
    }
    for (const c of channels) {
      if (!isObj(c) || !isIdx(c.sampler, samplers.length)) return bad('glb_animation', 'Animation channel sampler out of range.');
      const target = c.target;
      if (!isObj(target) || (target.node !== undefined && !isIdx(target.node, nodes.length))) return bad('glb_animation', 'Animation target node out of range.');
    }
  }

  let vertices = 0, triangles = 0, drawCalls = 0;
  for (let m = 0; m < meshes.length; m += 1) {
    const mesh = meshes[m];
    if (!isObj(mesh) || !Array.isArray(mesh.primitives)) return bad('glb_mesh', 'Invalid mesh primitives.');
    const instances = Math.max(1, meshRefs[m] ?? 0);
    for (const prim of mesh.primitives) {
      if (!isObj(prim) || !isObj(prim.attributes)) return bad('glb_primitive', 'Invalid mesh primitive.');
      const mode = prim.mode === undefined ? 4 : prim.mode;
      if (typeof mode !== 'number' || !Number.isInteger(mode) || mode < 0 || mode > 6) return bad('glb_primitive_mode', 'Invalid primitive mode.');
      if (prim.material !== undefined && !isIdx(prim.material, materials.length)) return bad('glb_primitive_material', 'Primitive material out of range.');
      let primVerts = 0;
      for (const idx of Object.values(prim.attributes)) {
        if (!isIdx(idx, accessors.length)) return bad('glb_attribute', 'Primitive attribute accessor out of range.');
        primVerts = Math.max(primVerts, accessors[idx]!.count);
      }
      const targets = arr(prim.targets);
      if (!targets) return bad('glb_morph', 'Morph targets must be an array.');
      for (const target of targets) {
        if (!isObj(target) || !Object.values(target).every((i) => isIdx(i, accessors.length))) return bad('glb_morph', 'Morph target accessor out of range.');
      }
      let elemCount = primVerts;
      if (prim.indices !== undefined) {
        if (!isIdx(prim.indices, accessors.length)) return bad('glb_indices', 'Primitive indices accessor out of range.');
        const acc = accessors[prim.indices]!;
        if (acc.type !== 'SCALAR' || !INDEX_COMPONENTS.has(acc.componentType)) return bad('glb_index_type', 'Index accessor must be SCALAR unsigned byte, short or int.');
        elemCount = acc.count;
      }
      const primTris = mode === 4 ? Math.floor(elemCount / 3) : mode === 5 || mode === 6 ? Math.max(0, elemCount - 2) : 0;
      vertices += primVerts * instances; triangles += primTris * instances; drawCalls += instances;
    }
  }
  if (vertices > MAX_DECODED_VERTICES) return bad('glb_vertices', `Decoded vertices (${vertices}) exceed ${MAX_DECODED_VERTICES}.`);
  if (triangles > MAX_DECODED_TRIANGLES) return bad('glb_triangles', `Decoded triangles (${triangles}) exceed ${MAX_DECODED_TRIANGLES}.`);
  if (drawCalls > MAX_DRAW_CALLS) return bad('glb_draw_calls', `Draw calls (${drawCalls}) exceed ${MAX_DRAW_CALLS}.`);
  return { ok: true, vertices, triangles, drawCalls, textures: Math.max(textures.length, images.length), textureGpuBytes, animationCount: anims.length };
}
