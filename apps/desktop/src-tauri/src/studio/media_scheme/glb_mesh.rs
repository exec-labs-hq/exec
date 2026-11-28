//! Animation and mesh checks for the GLB validator.

use serde_json::Value;

use super::glb_graph::{arr, idx, uint, Check, Obj};

const MAX_VERTICES: u64 = 400_000;
const MAX_TRIANGLES: u64 = 200_000;
const MAX_DRAWS: u64 = 100;

pub(super) struct Accessor {
    pub count: u64,
    pub component: u64,
    pub kind: String,
}

pub(super) fn check_animations(anims: &[Value], accessors: usize, nodes: usize) -> Check {
    for a in anims {
        let a = a.as_object().ok_or("glb_animation")?;
        let samplers = arr(a, "samplers").map_err(|_| "glb_animation")?;
        for s in samplers {
            let s = s.as_object().ok_or("glb_animation")?;
            if idx(s.get("input"), accessors).is_none() || idx(s.get("output"), accessors).is_none()
            {
                return Err("glb_animation");
            }
        }
        for c in arr(a, "channels").map_err(|_| "glb_animation")? {
            let c = c.as_object().ok_or("glb_animation")?;
            let target = c
                .get("target")
                .and_then(Value::as_object)
                .ok_or("glb_animation")?;
            if idx(c.get("sampler"), samplers.len()).is_none()
                || (target.contains_key("node") && idx(target.get("node"), nodes).is_none())
            {
                return Err("glb_animation");
            }
        }
    }
    Ok(())
}

pub(super) fn check_meshes(root: &Obj, acc: &[Accessor], materials: usize, refs: &[u64]) -> Check {
    let (mut verts, mut tris, mut draws) = (0u64, 0u64, 0u64);
    for (m, mesh) in arr(root, "meshes")?.iter().enumerate() {
        let prims = mesh
            .get("primitives")
            .and_then(Value::as_array)
            .ok_or("glb_mesh")?;
        let instances = refs.get(m).copied().unwrap_or(0).max(1);
        for p in prims {
            let p = p.as_object().ok_or("glb_primitive")?;
            let attrs = p
                .get("attributes")
                .and_then(Value::as_object)
                .ok_or("glb_primitive")?;
            let mode = if p.contains_key("mode") {
                uint(p.get("mode")).filter(|m| *m <= 6)
            } else {
                Some(4)
            }
            .ok_or("glb_primitive_mode")?;
            if p.contains_key("material") && idx(p.get("material"), materials).is_none() {
                return Err("glb_primitive_material");
            }
            let mut pv = 0;
            for v in attrs.values() {
                pv = pv.max(acc[idx(Some(v), acc.len()).ok_or("glb_attribute")?].count);
            }
            match p.get("targets") {
                None => {}
                Some(Value::Array(ts)) => {
                    for t in ts {
                        let t = t.as_object().ok_or("glb_morph")?;
                        if !t.values().all(|v| idx(Some(v), acc.len()).is_some()) {
                            return Err("glb_morph");
                        }
                    }
                }
                Some(_) => return Err("glb_morph"),
            }
            let mut elems = pv;
            if p.contains_key("indices") {
                let a = &acc[idx(p.get("indices"), acc.len()).ok_or("glb_indices")?];
                if a.kind != "SCALAR" || !matches!(a.component, 5121 | 5123 | 5125) {
                    return Err("glb_index_type");
                }
                elems = a.count;
            }
            let t = match mode {
                4 => elems / 3,
                5 | 6 => elems.saturating_sub(2),
                _ => 0,
            };
            verts += pv * instances;
            tris += t * instances;
            draws += instances;
        }
    }
    if verts > MAX_VERTICES {
        return Err("glb_vertices");
    }
    if tris > MAX_TRIANGLES {
        return Err("glb_triangles");
    }
    if draws > MAX_DRAWS {
        return Err("glb_draw_calls");
    }
    Ok(())
}
