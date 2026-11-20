//! Fail-before-fix tests for derive status IPC validation and A/V import classification.
use std::path::Path;

use serde_json::json;
use tauri::ipc::InvokeBody;

use super::derive::{decode_derive_status_args, MAX_DERIVE_STATUS_HASHES};
use super::lease::decode_media_lease_args;
use super::media::{classify_import_path, ImportKind, UNSUPPORTED_VIDEO_MESSAGE};

const HASH: &str = "0123456789abcdef0123456789abcdef01234567";
const PROJECT: &str = "cp_11111111-2222-3333-4444-555555555555";

#[test]
fn derive_status_args_validate_strictly_and_cap_at_64_hashes() {
    let ok = decode_derive_status_args(&InvokeBody::Json(json!({
        "project_id": PROJECT,
        "hashes": [HASH]
    })))
    .expect("valid args must decode");
    assert_eq!(ok.project_id, PROJECT);
    assert_eq!(ok.hashes, vec![HASH]);

    // Unknown field must fail (`deny_unknown_fields`).
    assert!(decode_derive_status_args(&InvokeBody::Json(json!({
        "project_id": PROJECT,
        "hashes": [HASH],
        "extra": true
    })))
    .is_err());

    // > 64 hashes must fail.
    let too_many: Vec<&str> = vec![HASH; MAX_DERIVE_STATUS_HASHES + 1];
    assert!(decode_derive_status_args(&InvokeBody::Json(json!({
        "project_id": PROJECT,
        "hashes": too_many
    })))
    .is_err());

    // Invalid project id or hash must fail.
    assert!(decode_derive_status_args(&InvokeBody::Json(json!({
        "project_id": "bad",
        "hashes": [HASH]
    })))
    .is_err());
    assert!(decode_derive_status_args(&InvokeBody::Json(json!({
        "project_id": PROJECT,
        "hashes": ["not-a-hash"]
    })))
    .is_err());
}

#[test]
fn classify_import_path_splits_images_supported_av_and_unsupported_video() {
    assert_eq!(
        classify_import_path(Path::new("/tmp/a.png")),
        ImportKind::Image
    );
    assert_eq!(
        classify_import_path(Path::new("/tmp/a.HEIC")),
        ImportKind::Image
    );
    for ext in [
        "mp4", "mov", "m4v", "MP4", "m4a", "mp3", "wav", "aac", "aiff",
    ] {
        assert_eq!(
            classify_import_path(Path::new(&format!("/tmp/clip.{ext}"))),
            ImportKind::Media,
            "ext {ext}"
        );
    }
    for ext in ["webm", "mkv", "avi", "WEBM"] {
        assert_eq!(
            classify_import_path(Path::new(&format!("/tmp/bad.{ext}"))),
            ImportKind::UnsupportedVideo,
            "ext {ext}"
        );
    }
    assert_eq!(
        UNSUPPORTED_VIDEO_MESSAGE,
        "Exec can't read this video format. Convert it to MP4 or MOV and add it again."
    );
}

#[test]
fn media_lease_args_validate_strictly_and_deny_unknown_fields() {
    let ok = decode_media_lease_args(&InvokeBody::Json(json!({
        "project_id": PROJECT,
        "hash": HASH
    })))
    .expect("valid studio_media_lease args must decode");
    assert_eq!(ok.project_id, PROJECT);
    assert_eq!(ok.hash, HASH);

    for invalid in [
        json!({ "project_id": PROJECT, "hash": HASH, "extra": 1 }),
        json!({ "project_id": "bad_project", "hash": HASH }),
        json!({ "project_id": PROJECT, "hash": "NOT_LOWER_SHA1" }),
        json!({ "project_id": PROJECT }),
    ] {
        assert!(
            decode_media_lease_args(&InvokeBody::Json(invalid.clone())).is_err(),
            "{invalid}"
        );
    }
    assert!(decode_media_lease_args(&InvokeBody::Raw(vec![1, 2, 3])).is_err());
}
