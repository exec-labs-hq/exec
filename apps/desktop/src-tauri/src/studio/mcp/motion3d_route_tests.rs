//! Unit tests for `video_motion_write` `scene3d` validation, mutual exclusion, and GLB binary verification.

use serde_json::{json, Map, Value};

use super::{validate_and_forward_scene3d, validate_place_object, MAX_SCENE3D_WIRE_BYTES};
use crate::studio::mcp::provider::strict_top_level;
use crate::studio::media_scheme::motion3d::verify_glb_bytes;

fn valid_glb_with_json(json_str: &str) -> Vec<u8> {
    let mut json_bytes = json_str.as_bytes().to_vec();
    while !json_bytes.len().is_multiple_of(4) {
        json_bytes.push(b' ');
    }
    let bin_bytes = [0u8; 16];
    let total_len = (12 + 8 + json_bytes.len() + 8 + bin_bytes.len()) as u32;
    let mut out = Vec::with_capacity(total_len as usize);
    out.extend_from_slice(b"glTF");
    out.extend_from_slice(&2u32.to_le_bytes());
    out.extend_from_slice(&total_len.to_le_bytes());
    out.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&0x4E4F534Au32.to_le_bytes());
    out.extend_from_slice(&json_bytes);
    out.extend_from_slice(&(bin_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&0x004E4942u32.to_le_bytes());
    out.extend_from_slice(&bin_bytes);
    out
}

#[test]
fn scene3d_route_validator_accepts_clean_payload_and_rejects_paths_urls_and_bad_assets() {
    let valid_hash = "0123456789abcdef0123456789abcdef01234567";
    let args: Map<String, Value> = serde_json::from_value(json!({
        "scene3d": {"version": 1, "rendererAbi": "motion3d-v1", "durationMs": 3000},
        "assets": {"device": valid_hash, "poster_tex": valid_hash}
    }))
    .expect("map");
    let mut forwarded = Map::new();
    assert!(validate_and_forward_scene3d(&args, &mut forwarded).expect("valid scene3d"));
    assert_eq!(forwarded["assets"]["device"], json!(valid_hash));

    for bad in [
        json!({"scene3d": {"version": 1, "nested": {"url": "https://evil.example/a.glb"}}}),
        json!({"scene3d": {"version": 1, "nodes": [{"path": "/etc/passwd"}]}}),
        json!({"assets": {"device": valid_hash}}),
        json!({"scene3d": {"version": 1}, "assets": {"__proto__": valid_hash}}),
        json!({"scene3d": {"version": 1}, "assets": {"device": "not-a-sha1"}}),
    ] {
        let map: Map<String, Value> = serde_json::from_value(bad.clone()).expect("map");
        let mut out = Map::new();
        assert!(
            validate_and_forward_scene3d(&map, &mut out).is_err(),
            "expected rejection for {bad}"
        );
    }

    let huge = "x".repeat(MAX_SCENE3D_WIRE_BYTES + 64);
    let huge_map: Map<String, Value> =
        serde_json::from_value(json!({"scene3d": {"version": 1, "pad": huge}})).expect("map");
    let mut out = Map::new();
    assert!(validate_and_forward_scene3d(&huge_map, &mut out).is_err());

    assert!(
        validate_place_object(&json!({"id": "c1", "track": "t1", "start": 0, "dur": 90})).is_ok()
    );
    assert!(validate_place_object(&json!({"start": "end", "dur": 60})).is_ok());
    assert!(validate_place_object(&json!({"start": 0, "dur": 0})).is_err());
    assert!(validate_place_object(&json!({"start": 0, "dur": 30, "url": "x"})).is_err());
}

#[test]
fn video_motion_write_schema_accepts_scene3d_and_rejects_unknown_top_level_fields() {
    assert!(strict_top_level(
        "video_motion_write",
        json!({
            "canvas": "cp_test",
            "scene3d": {"version": 1, "rendererAbi": "motion3d-v1"},
            "assets": {"device": "0123456789abcdef0123456789abcdef01234567"},
            "place": {"start": 0, "dur": 90}
        }),
    )
    .is_ok());

    assert!(strict_top_level(
        "video_motion_write",
        json!({"canvas": "cp_test", "scene3d": {"version": 1}, "unexpected": true}),
    )
    .is_err());
}

#[test]
fn verify_glb_bytes_enforces_binary_gltf_v2_header_and_blocks_external_uris() {
    let clean = valid_glb_with_json(r#"{"asset":{"version":"2.0"}}"#);
    assert!(verify_glb_bytes(&clean).is_ok());

    let mut bad_magic = clean.clone();
    bad_magic[0] = b'X';
    assert!(verify_glb_bytes(&bad_magic).is_err());

    assert!(verify_glb_bytes(&clean[..10]).is_err());
    let mut bad_len = clean.clone();
    bad_len.push(0);
    assert!(verify_glb_bytes(&bad_len).is_err());

    let external_uri = valid_glb_with_json(
        r#"{"asset":{"version":"2.0"},"images":[{"uri":"https://evil.example/tex.png"}]}"#,
    );
    assert!(verify_glb_bytes(&external_uri).is_err());
}
