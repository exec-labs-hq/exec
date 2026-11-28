//! Rust half of the GLB validator parity suite; vectors are shared with the TypeScript tests.

use serde_json::Value;

use super::glb_validate::validate_glb;

const VECTORS: &str =
    include_str!("../../../../../../packages/editor/test/scene3d/glb-parity-vectors.json");

fn build_glb(gltf: &Value, bin_len: usize) -> Vec<u8> {
    let mut json = serde_json::to_vec(gltf).unwrap();
    while !json.len().is_multiple_of(4) {
        json.push(b' ');
    }
    let total = 12 + 8 + json.len() + if bin_len > 0 { 8 + bin_len } else { 0 };
    let mut out = Vec::with_capacity(total);
    out.extend_from_slice(b"glTF");
    out.extend_from_slice(&2u32.to_le_bytes());
    out.extend_from_slice(&(total as u32).to_le_bytes());
    out.extend_from_slice(&(json.len() as u32).to_le_bytes());
    out.extend_from_slice(&0x4E4F_534Au32.to_le_bytes());
    out.extend_from_slice(&json);
    if bin_len > 0 {
        out.extend_from_slice(&(bin_len as u32).to_le_bytes());
        out.extend_from_slice(&0x004E_4942u32.to_le_bytes());
        out.resize(total, 0);
    }
    out
}

#[test]
fn rust_validator_matches_typescript_vectors_rule_for_rule() {
    let vectors: Vec<Value> = serde_json::from_str(VECTORS).unwrap();
    assert!(vectors.len() >= 28);
    for v in vectors {
        let name = v["name"].as_str().unwrap();
        let expect = v["expect"].as_str().unwrap();
        let bytes = build_glb(&v["gltf"], v["bin"].as_u64().unwrap() as usize);
        let got = validate_glb(&bytes);
        match (expect, got) {
            ("ok", Ok(())) => {}
            (code, Err(actual)) if code == actual => {}
            (code, other) => panic!("vector {name:?}: expected {code}, got {other:?}"),
        }
    }
}

#[test]
fn rust_validator_rejects_truncated_and_oversized_headers_without_panicking() {
    for len in 0..24 {
        assert!(validate_glb(&vec![0u8; len]).is_err());
    }
    let mut bytes = build_glb(&serde_json::json!({"asset": {"version": "2.0"}}), 0);
    bytes[8] = 0xFF;
    assert_eq!(validate_glb(&bytes), Err("glb_length"));
}
