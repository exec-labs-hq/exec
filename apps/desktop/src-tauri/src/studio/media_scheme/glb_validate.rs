//! Full GLB validator, rule-for-rule parity with `packages/editor/src/scene3d/glb-*.ts`.
//! Every GLB ingress and egress (import, MCP, package, scheme, capture staging) goes through it.

use serde_json::Value;

use super::glb_buffers::{
    check_accessors, check_buffers, check_views, parse_bin, View, MAX_GPU_BYTES,
};
use super::glb_graph::{arr, check_node_graph, idx, image_dims, Check, Obj};
use super::glb_mesh::{check_animations, check_meshes, Accessor};

const MAX_GLB_BYTES: usize = 33_554_432;
const MAX_JSON_BYTES: usize = 2_097_152;
const MAX_TEXTURE_EDGE: u32 = 2048;

pub(crate) fn validate_glb(bytes: &[u8]) -> Check {
    let u32le = |o: usize| {
        u32::from_le_bytes([bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]]) as usize
    };
    if bytes.len() < 20 || bytes.len() > MAX_GLB_BYTES {
        return Err("glb_size");
    }
    if &bytes[..4] != b"glTF" {
        return Err("glb_magic");
    }
    if u32le(4) != 2 {
        return Err("glb_version");
    }
    if u32le(8) != bytes.len() {
        return Err("glb_length");
    }
    let json_len = u32le(12);
    if u32le(16) != 0x4E4F_534A {
        return Err("glb_json_chunk");
    }
    if json_len == 0
        || json_len % 4 != 0
        || json_len > MAX_JSON_BYTES
        || 20 + json_len > bytes.len()
    {
        return Err("glb_json_size");
    }
    let text = std::str::from_utf8(&bytes[20..20 + json_len]).map_err(|_| "glb_utf8")?;
    if text.contains('\0') {
        return Err("glb_utf8");
    }
    let root: Value = serde_json::from_str(text).map_err(|_| "glb_json_parse")?;
    let root = root.as_object().ok_or("glb_json_root")?;
    if root
        .get("asset")
        .and_then(|a| a.get("version"))
        .and_then(Value::as_str)
        != Some("2.0")
    {
        return Err("glb_asset_version");
    }
    let bin = parse_bin(bytes, 20 + json_len)?;
    if ["extensionsUsed", "extensionsRequired"]
        .iter()
        .any(|k| match root.get(*k) {
            None => false,
            Some(Value::Array(a)) => !a.is_empty(),
            Some(_) => true,
        })
    {
        return Err("glb_extensions");
    }
    let buf_len = check_buffers(root, bin)?;
    let views = check_views(root, buf_len)?;
    let (accessors, accessor_bytes) = check_accessors(root, &views)?;
    let nodes: Vec<&Obj> = arr(root, "nodes")?
        .iter()
        .map(Value::as_object)
        .collect::<Option<_>>()
        .ok_or("glb_graph")?;
    let meshes = arr(root, "meshes")?;
    let refs = check_node_graph(&nodes, meshes.len())?;
    let tex_bytes = check_refs(root, &accessors, &views, &nodes, &refs, bin)?;
    if accessor_bytes + tex_bytes > MAX_GPU_BYTES {
        return Err("glb_gpu_budget");
    }
    Ok(())
}

fn check_refs(
    root: &Obj,
    acc: &[Accessor],
    views: &[(View, Option<u64>)],
    nodes: &[&Obj],
    refs: &[u64],
    bin: Option<&[u8]>,
) -> Check<u64> {
    let images = arr(root, "images")?;
    let (textures, materials, skins, anims) = (
        arr(root, "textures")?,
        arr(root, "materials")?,
        arr(root, "skins")?,
        arr(root, "animations")?,
    );
    let mut tex_bytes = 0u64;
    for img in images {
        let img = img.as_object().ok_or("glb_external_uri")?;
        if img.contains_key("uri") {
            return Err("glb_external_uri");
        }
        let mime = img.get("mimeType").and_then(Value::as_str);
        if mime != Some("image/png") && mime != Some("image/jpeg") {
            return Err("glb_image_mime");
        }
        let (Some(i), Some(bin)) = (idx(img.get("bufferView"), views.len()), bin) else {
            return Err("glb_image_view");
        };
        let (start, end) = (
            views[i].0.offset as usize,
            (views[i].0.offset + views[i].0.len) as usize,
        );
        let (w, h) = image_dims(mime == Some("image/png"), &bin[start..end])
            .ok_or("glb_texture_dimensions")?;
        if w < 1 || h < 1 || w > MAX_TEXTURE_EDGE || h > MAX_TEXTURE_EDGE {
            return Err("glb_texture_dimensions");
        }
        tex_bytes += (u64::from(w) * u64::from(h) * 16).div_ceil(3);
    }
    for t in textures {
        let t = t.as_object().ok_or("glb_texture_source")?;
        if t.contains_key("source") && idx(t.get("source"), images.len()).is_none() {
            return Err("glb_texture_source");
        }
    }
    for m in materials {
        let m = m.as_object().ok_or("glb_material")?;
        let pbr = m.get("pbrMetallicRoughness").and_then(Value::as_object);
        let slots = [
            pbr.and_then(|p| p.get("baseColorTexture")),
            pbr.and_then(|p| p.get("metallicRoughnessTexture")),
            m.get("normalTexture"),
            m.get("occlusionTexture"),
            m.get("emissiveTexture"),
        ];
        for slot in slots.into_iter().flatten() {
            if idx(slot.get("index"), textures.len()).is_none() {
                return Err("glb_material_texture");
            }
        }
    }
    for s in skins {
        let s = s.as_object().ok_or("glb_skin")?;
        let joints = s
            .get("joints")
            .and_then(Value::as_array)
            .ok_or("glb_skin")?;
        if !joints.iter().all(|j| idx(Some(j), nodes.len()).is_some())
            || (s.contains_key("inverseBindMatrices")
                && idx(s.get("inverseBindMatrices"), acc.len()).is_none())
            || (s.contains_key("skeleton") && idx(s.get("skeleton"), nodes.len()).is_none())
        {
            return Err("glb_skin");
        }
    }
    if nodes
        .iter()
        .any(|n| n.contains_key("skin") && idx(n.get("skin"), skins.len()).is_none())
    {
        return Err("glb_skin");
    }
    check_animations(anims, acc.len(), nodes.len())?;
    check_meshes(root, acc, materials.len(), refs)?;
    Ok(tex_bytes)
}
