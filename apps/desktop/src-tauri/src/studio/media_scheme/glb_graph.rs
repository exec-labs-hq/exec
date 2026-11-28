//! Node-graph and image-header checks for the GLB validator.

use serde_json::{Map, Value};

pub(super) type Obj = Map<String, Value>;
pub(super) type Check<T = ()> = Result<T, &'static str>;
const MAX_NODE_DEPTH: usize = 32;

pub(super) fn idx(v: Option<&Value>, len: usize) -> Option<usize> {
    v.and_then(Value::as_u64)
        .map(|n| n as usize)
        .filter(|n| *n < len)
}
pub(super) fn uint(v: Option<&Value>) -> Option<u64> {
    v.and_then(Value::as_u64)
}
pub(super) fn arr<'a>(root: &'a Obj, key: &str) -> Check<&'a [Value]> {
    match root.get(key) {
        None => Ok(&[]),
        Some(Value::Array(a)) => Ok(a),
        Some(_) => Err("glb_graph"),
    }
}

/// Iterative graph check: single parent, acyclic, bounded depth. Returns per-mesh reference counts.
pub(super) fn check_node_graph(nodes: &[&Obj], mesh_count: usize) -> Check<Vec<u64>> {
    let n = nodes.len();
    let (mut children, mut refs) = (Vec::with_capacity(n), vec![0u64; mesh_count]);
    for node in nodes {
        if node.contains_key("mesh") {
            refs[idx(node.get("mesh"), mesh_count).ok_or("glb_node_mesh")?] += 1;
        }
        let list: Vec<usize> = match node.get("children") {
            None => Vec::new(),
            Some(Value::Array(a)) => a
                .iter()
                .map(|c| idx(Some(c), n))
                .collect::<Option<_>>()
                .ok_or("glb_node_children")?,
            Some(_) => return Err("glb_node_children"),
        };
        children.push(list);
    }
    let mut has_parent = vec![false; n];
    for c in children.iter().flatten() {
        if std::mem::replace(&mut has_parent[*c], true) {
            return Err("glb_node_multi_parent");
        }
    }
    let (mut visited, mut stack) = (0usize, Vec::new());
    for root in (0..n).filter(|i| !has_parent[*i]) {
        stack.push((root, 1usize));
        while let Some((i, depth)) = stack.pop() {
            visited += 1;
            if depth > MAX_NODE_DEPTH {
                return Err("glb_node_depth");
            }
            stack.extend(children[i].iter().map(|c| (*c, depth + 1)));
        }
    }
    if visited != n {
        return Err("glb_node_cycle");
    }
    Ok(refs)
}

/// PNG IHDR or JPEG SOF0-2 dimensions.
pub(super) fn image_dims(png: bool, d: &[u8]) -> Option<(u32, u32)> {
    let be32 = |o: usize| u32::from_be_bytes([d[o], d[o + 1], d[o + 2], d[o + 3]]);
    if png {
        let ok = d.len() >= 33
            && be32(0) == 0x8950_4E47
            && be32(4) == 0x0D0A_1A0A
            && be32(8) == 13
            && be32(12) == 0x4948_4452;
        return ok.then(|| (be32(16), be32(20)));
    }
    if d.len() < 11 || d[0] != 0xFF || d[1] != 0xD8 {
        return None;
    }
    let mut pos = 2;
    while pos < d.len() {
        if d[pos] != 0xFF {
            return None;
        }
        while pos < d.len() && d[pos] == 0xFF {
            pos += 1;
        }
        let marker = *d.get(pos)?;
        pos += 1;
        if marker == 0xD8 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            continue;
        }
        if marker == 0xD9 || marker == 0xDA || pos + 2 > d.len() {
            return None;
        }
        let seg = usize::from(u16::from_be_bytes([d[pos], d[pos + 1]]));
        if seg < 2 || pos + seg > d.len() {
            return None;
        }
        if matches!(marker, 0xC0..=0xC2) {
            return (seg >= 7).then(|| {
                (
                    u32::from(u16::from_be_bytes([d[pos + 5], d[pos + 6]])),
                    u32::from(u16::from_be_bytes([d[pos + 3], d[pos + 4]])),
                )
            });
        }
        pos += seg;
    }
    None
}
