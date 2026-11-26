//! Fail-before-fix tests for `video_media_probe` and `video_media_frame` argument validation,
//! descriptor bounds, routing, activity labels, and read-only authorization enforcement.
use serde_json::{json, Map, Value};

use super::{
    build_frame_place_args, check_write_allowed, extract_near_placement, extract_node_media_hash,
    extract_timeline_clip_hash, map_get_node_failure, parse_frame_args, parse_media_selector,
    parse_probe_node, Failure, FrameAt, SelectorKind, TempOutDir, NEAR_GAP,
};
use crate::studio::mcp::{
    activity::{activity_label, descriptor_effect},
    route::{kind, Kind},
    schemas::descriptors,
};
use exec_mcp_protocol::tool::Effect;

fn map(value: Value) -> Map<String, Value> {
    value.as_object().unwrap().clone()
}

#[test]
fn video_descriptors_exist_are_strict_and_under_24_kb() {
    let all = descriptors();
    let probe = all
        .iter()
        .find(|d| d.name == "video_media_probe")
        .expect("video_media_probe descriptor");
    assert_eq!(probe.effect, Effect::Read);
    assert_eq!(probe.timeout_ms, Some(15_000));
    assert_eq!(probe.input_schema["additionalProperties"], json!(false));

    let frame = all
        .iter()
        .find(|d| d.name == "video_media_frame")
        .expect("video_media_frame descriptor");
    assert_eq!(frame.effect, Effect::Write);
    assert_eq!(frame.timeout_ms, Some(20_000));
    assert_eq!(frame.input_schema["additionalProperties"], json!(false));

    let video_json = serde_json::to_vec(&vec![probe, frame]).unwrap();
    assert!(
        video_json.len() <= 24 * 1024,
        "video descriptors must stay under 24 KB, got {}",
        video_json.len()
    );
}

#[test]
fn video_tools_route_to_kind_video_and_have_activity_labels() {
    assert!(matches!(kind("video_media_probe"), Some(Kind::Video)));
    assert!(matches!(kind("video_media_frame"), Some(Kind::Video)));
    assert_eq!(descriptor_effect("video_media_probe"), Some(Effect::Read));
    assert_eq!(descriptor_effect("video_media_frame"), Some(Effect::Write));
    assert!(activity_label("video_media_probe").is_some());
    assert!(activity_label("video_media_frame").is_some());
}

#[test]
fn parse_probe_and_frame_args_validate_good_and_bad_inputs() {
    assert_eq!(
        parse_probe_node(&map(json!({"canvas": "cp_1", "node": "12:3"}))).unwrap(),
        "12:3"
    );
    for bad in [
        json!({"canvas": "cp_1"}),
        json!({"canvas": "cp_1", "node": ""}),
        json!({"canvas": "cp_1", "node": 42}),
        json!({"canvas": "cp_1", "node": "x".repeat(129)}),
    ] {
        assert!(parse_probe_node(&map(bad)).is_err());
    }

    let first = parse_frame_args(&map(
        json!({"canvas": "cp_1", "node": "1:2", "at": "first"}),
    ))
    .unwrap();
    assert_eq!(first.at, FrameAt::First);
    assert_eq!(first.near, None);

    let last = parse_frame_args(&map(
        json!({"canvas": "cp_1", "node": "1:2", "at": "last", "near": "1:9"}),
    ))
    .unwrap();
    assert_eq!(last.at, FrameAt::Last);
    assert_eq!(last.near.as_deref(), Some("1:9"));

    let ms = parse_frame_args(&map(json!({"canvas": "cp_1", "node": "1:2", "at": 1500}))).unwrap();
    assert_eq!(ms.at, FrameAt::Ms(1500));

    for bad in [
        json!({"canvas": "cp_1", "node": "1:2"}),
        json!({"canvas": "cp_1", "node": "1:2", "at": "middle"}),
        json!({"canvas": "cp_1", "node": "1:2", "at": -1}),
        json!({"canvas": "cp_1", "node": "1:2", "at": 1.5}),
        json!({"canvas": "cp_1", "node": "1:2", "at": "first", "near": ""}),
    ] {
        assert!(parse_frame_args(&map(bad.clone())).is_err(), "{bad}");
    }

    // Editor project-scoped selectors (`hash`, `media`, `clip`) are accepted and mutually exclusive.
    let hash = "0123456789abcdef0123456789abcdef01234567";
    let by_hash = parse_media_selector(&map(json!({"canvas": "cp_1", "hash": hash}))).unwrap();
    assert_eq!(
        (by_hash.kind, by_hash.value.as_str()),
        (SelectorKind::Hash, hash)
    );
    let by_media = parse_media_selector(&map(json!({"canvas": "cp_1", "media": hash}))).unwrap();
    assert_eq!(by_media.kind, SelectorKind::Media);
    let by_clip =
        parse_frame_args(&map(json!({"canvas": "cp_1", "clip": "c_hero", "at": 250}))).unwrap();
    assert_eq!(
        (by_clip.selector.kind, by_clip.selector.value.as_str()),
        (SelectorKind::Clip, "c_hero")
    );
    assert!(parse_media_selector(&map(
        json!({"canvas": "cp_1", "node": "1:2", "clip": "c_1"})
    ))
    .is_err());

    let tl =
        json!({"clips": [{"id": "c_hero", "type": "media", "src": {"hash": hash, "ext": "mp4"}}]});
    assert_eq!(
        extract_timeline_clip_hash(&tl, "c_hero").as_deref(),
        Some(hash)
    );
    assert_eq!(extract_timeline_clip_hash(&tl, "c_missing"), None);
}

#[test]
fn read_only_grant_refuses_frame_write_and_allows_writable() {
    assert!(check_write_allowed(false).is_ok());
    let err = check_write_allowed(true).unwrap_err();
    assert_eq!(err.code, "not_allowed");
}

#[test]
fn extract_node_media_hash_reads_media_attr_and_fills() {
    let hash = "0123456789abcdef0123456789abcdef01234567";
    let with_media = json!({
        "nodes": [{
            "id": "1:2",
            "media": { "kind": "video", "hash": hash, "ext": "mp4" }
        }]
    });
    assert_eq!(
        extract_node_media_hash(&with_media, "1:2").as_deref(),
        Some(hash)
    );
    assert_eq!(extract_node_media_hash(&with_media, "9:9"), None);

    let with_derived_fill = json!({
        "id": "1:5",
        "fills": [
            { "type": "SOLID" },
            { "type": "IMAGE", "imageHash": format!("derived:{hash}/poster-v1.jpg") }
        ]
    });
    assert_eq!(
        extract_node_media_hash(&with_derived_fill, "1:5").as_deref(),
        Some(hash)
    );
}

#[test]
fn near_placement_computes_offset_and_refuses_missing_layer() {
    let single = json!({"id": "2:1", "x": 100.0, "y": 240.0, "width": 320.0, "height": 180.0});
    assert_eq!(
        extract_near_placement(&single, "2:1"),
        Some((100.0 + 320.0 + NEAR_GAP, 240.0))
    );
    assert_eq!(extract_near_placement(&single, "9:9"), None);

    let list = json!({"nodes": [{"id": "3:4", "x": -20.0, "y": 15.0, "width": 200.0}]});
    assert_eq!(
        extract_near_placement(&list, "3:4"),
        Some((-20.0 + 200.0 + NEAR_GAP, 15.0))
    );

    let with_at = build_frame_place_args(
        "cp_1",
        "mcp:abc".into(),
        "agent:run-1",
        "0".repeat(40),
        Some((468.0, 240.0)),
    );
    assert_eq!(with_at["at"], json!({"x": 468.0, "y": 240.0}));

    let without_at = build_frame_place_args(
        "cp_1",
        "mcp:abc".into(),
        "agent:run-1",
        "0".repeat(40),
        None,
    );
    assert!(without_at.get("at").is_none());

    let host_unknown = crate::studio::host::errors::response(&json!({
        "code": "invalid_arguments",
        "details": { "reason": "unknown_node", "field": "id" }
    }));
    match map_get_node_failure(host_unknown.into()) {
        Failure::Early(err) => assert_eq!(err.code, "not_found"),
        Failure::Late(_) => panic!("unknown_node from get_node must map to not_found"),
    }
}

#[test]
fn temp_out_dir_sets_0700_permissions_and_cleans_up_on_drop() {
    let root = std::env::temp_dir().join(format!("exec-frame-raii-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&root).unwrap();
    let created_path = {
        let guard = TempOutDir::create(&root).unwrap();
        let path = guard.path().to_path_buf();
        assert!(path.is_dir());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::symlink_metadata(&path)
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o700, "TempOutDir must be mode 0700");
        }
        std::fs::write(path.join("frame.png"), b"partial").unwrap();
        path
    };
    assert!(
        !created_path.exists(),
        "TempOutDir must delete its directory on drop"
    );
    let _ = std::fs::remove_dir_all(&root);
}
