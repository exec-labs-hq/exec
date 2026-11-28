//! Container-level GLB checks: BIN chunk, buffers, bufferViews, accessors and the aggregate byte budget.

use serde_json::Value;

use super::glb_graph::{arr, idx, uint, Check, Obj};
use super::glb_mesh::Accessor;

pub(super) const MAX_GPU_BYTES: u64 = 134_217_728;

pub(super) struct View {
    pub offset: u64,
    pub len: u64,
}

pub(super) fn comp_bytes(c: u64) -> Option<u64> {
    match c {
        5120 | 5121 => Some(1),
        5122 | 5123 => Some(2),
        5125 | 5126 => Some(4),
        _ => None,
    }
}
pub(super) fn type_count(t: &str) -> Option<u64> {
    match t {
        "SCALAR" => Some(1),
        "VEC2" => Some(2),
        "VEC3" => Some(3),
        "VEC4" | "MAT2" => Some(4),
        "MAT3" => Some(9),
        "MAT4" => Some(16),
        _ => None,
    }
}

/// Returns `Ok(())` or the stable rule code shared with the TypeScript validator.
pub(super) fn parse_bin(bytes: &[u8], at: usize) -> Check<Option<&[u8]>> {
    if at >= bytes.len() {
        return Ok(None);
    }
    if at + 8 > bytes.len() {
        return Err("glb_bin_header");
    }
    let len = u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]]) as usize;
    if u32::from_le_bytes([bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]])
        != 0x004E_4942
    {
        return Err("glb_chunk_type");
    }
    if at + 8 + len > bytes.len() {
        return Err("glb_bin_bounds");
    }
    if at + 8 + len != bytes.len() {
        return Err("glb_extra_chunk");
    }
    Ok(Some(&bytes[at + 8..at + 8 + len]))
}

pub(super) fn check_buffers(root: &Obj, bin: Option<&[u8]>) -> Check<Vec<u64>> {
    let bufs = arr(root, "buffers").map_err(|_| "glb_buffers")?;
    if bufs.len() > 1 {
        return Err("glb_buffers");
    }
    let mut lens = Vec::new();
    for b in bufs {
        let b = b.as_object().ok_or("glb_external_uri")?;
        if b.contains_key("uri") {
            return Err("glb_external_uri");
        }
        let len = uint(b.get("byteLength")).ok_or("glb_buffer_bounds")?;
        if bin.is_none_or(|d| len > d.len() as u64) {
            return Err("glb_buffer_bounds");
        }
        lens.push(len);
    }
    Ok(lens)
}

pub(super) fn check_views(root: &Obj, buf_lens: Vec<u64>) -> Check<Vec<(View, Option<u64>)>> {
    let mut out = Vec::new();
    for v in arr(root, "bufferViews").map_err(|_| "glb_buffer_views")? {
        let v = v.as_object().ok_or("glb_buffer_view")?;
        let buffer = idx(v.get("buffer"), buf_lens.len()).ok_or("glb_buffer_view")?;
        let offset = if v.contains_key("byteOffset") {
            uint(v.get("byteOffset"))
        } else {
            Some(0)
        };
        let (offset, len) = (
            offset.ok_or("glb_buffer_view_bounds")?,
            uint(v.get("byteLength")).ok_or("glb_buffer_view_bounds")?,
        );
        if offset.saturating_add(len) > buf_lens[buffer] {
            return Err("glb_buffer_view_bounds");
        }
        let stride = match v.get("byteStride") {
            None => None,
            Some(s) => Some(
                uint(Some(s))
                    .filter(|s| (4..=252).contains(s) && s % 4 == 0)
                    .ok_or("glb_buffer_stride")?,
            ),
        };
        out.push((View { offset, len }, stride));
    }
    Ok(out)
}

pub(super) fn check_accessors(
    root: &Obj,
    views: &[(View, Option<u64>)],
) -> Check<(Vec<Accessor>, u64)> {
    let (mut out, mut total) = (Vec::new(), 0u64);
    for a in arr(root, "accessors").map_err(|_| "glb_accessors")? {
        let a = a.as_object().ok_or("glb_accessor")?;
        let (Some(component), Some(kind), Some(count)) = (
            uint(a.get("componentType")),
            a.get("type").and_then(Value::as_str),
            uint(a.get("count")),
        ) else {
            return Err("glb_accessor");
        };
        if a.contains_key("sparse") {
            return Err("glb_accessor_sparse");
        }
        let (Some(cb), Some(tc)) = (comp_bytes(component), type_count(kind)) else {
            return Err("glb_accessor_type");
        };
        let elem = cb * tc;
        let offset = if a.contains_key("byteOffset") {
            uint(a.get("byteOffset"))
        } else {
            Some(0)
        }
        .ok_or("glb_accessor_offset")?;
        total = total.saturating_add(count.saturating_mul(elem));
        if total > MAX_GPU_BYTES {
            return Err("glb_gpu_budget");
        }
        if a.contains_key("bufferView") {
            let (view, stride) =
                &views[idx(a.get("bufferView"), views.len()).ok_or("glb_accessor_view")?];
            let stride = stride.unwrap_or(elem);
            if stride < elem || stride % cb != 0 {
                return Err("glb_accessor_stride");
            }
            if (view.offset + offset) % cb != 0 {
                return Err("glb_accessor_alignment");
            }
            let needed = if count == 0 {
                offset
            } else {
                offset
                    .saturating_add((count - 1).saturating_mul(stride))
                    .saturating_add(elem)
            };
            if needed > view.len {
                return Err("glb_accessor_bounds");
            }
        }
        out.push(Accessor {
            count,
            component,
            kind: kind.to_string(),
        });
    }
    Ok((out, total))
}
