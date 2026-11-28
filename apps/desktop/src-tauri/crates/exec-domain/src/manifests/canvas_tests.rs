//! Contract tests for canvas manifest media kinds, per-kind caps, and backwards compatibility.
use serde_json::{json, Value};

use super::canvas::{manifest_is_valid, Manifest};

const HASH_A: &str = "0123456789abcdef0123456789abcdef01234567";
const HASH_B: &str = "abcdef0123456789abcdef0123456789abcdef01";
const HASH_C: &str = "1111111111111111111111111111111111111111";

const IMAGE_CAP: u64 = 100 * 1024 * 1024;
const AUDIO_CAP: u64 = 512 * 1024 * 1024;
const VIDEO_CAP: u64 = 8 * 1024 * 1024 * 1024;

fn manifest_with_media(media: Value) -> Manifest {
    serde_json::from_value(json!({
        "schema": 1,
        "id": "cp_11111111-2222-3333-4444-555555555555",
        "title": "Demo Canvas",
        "createdAt": "2026-11-19T12:00:00Z",
        "engine": "exec-studio@1",
        "root": "0:0",
        "pages": [{"id": "0:1", "name": "Page 1", "file": "pages/001-page-1.jsonl"}],
        "media": media
    }))
    .expect("manifest JSON parses")
}

#[test]
fn old_image_only_manifest_without_kind_remains_valid() {
    let manifest = manifest_with_media(json!([{
        "hash": HASH_A,
        "ext": "png",
        "mime": "image/png",
        "bytes": 4096,
        "width": 1280,
        "height": 720,
        "source": "imported"
    }]));
    assert!(manifest_is_valid(&manifest));
}

#[test]
fn image_cap_is_100_mib() {
    let ok = manifest_with_media(json!([{
        "hash": HASH_A,
        "ext": "png",
        "mime": "image/png",
        "bytes": IMAGE_CAP,
        "width": 100,
        "height": 100,
        "source": "imported"
    }]));
    assert!(manifest_is_valid(&ok));

    let too_big = manifest_with_media(json!([{
        "hash": HASH_A,
        "ext": "png",
        "mime": "image/png",
        "bytes": IMAGE_CAP + 1,
        "width": 100,
        "height": 100,
        "source": "imported"
    }]));
    assert!(!manifest_is_valid(&too_big));
}

#[test]
fn video_and_audio_extensions_and_caps_validate() {
    for ext in ["mp4", "mov", "m4v"] {
        let valid = manifest_with_media(json!([{
            "hash": HASH_A,
            "kind": "video",
            "ext": ext,
            "mime": "video/mp4",
            "bytes": VIDEO_CAP,
            "width": 3840,
            "height": 2160,
            "source": "imported",
            "durationMs": 12500,
            "fps": 29.97,
            "hasAudio": true,
            "codec": "hvc1",
            "rotation": 90,
            "vfr": true,
            "bitrateKbps": 42000
        }]));
        assert!(manifest_is_valid(&valid), "video ext {ext} should be valid");

        let over = manifest_with_media(json!([{
            "hash": HASH_A,
            "kind": "video",
            "ext": ext,
            "mime": "video/mp4",
            "bytes": VIDEO_CAP + 1,
            "width": 1920,
            "height": 1080,
            "source": "imported"
        }]));
        assert!(!manifest_is_valid(&over), "video over 8 GiB must fail");
    }

    for ext in ["m4a", "mp3", "wav", "aac", "aiff"] {
        let valid = manifest_with_media(json!([{
            "hash": HASH_B,
            "kind": "audio",
            "ext": ext,
            "mime": "audio/mpeg",
            "bytes": AUDIO_CAP,
            "width": 0,
            "height": 0,
            "source": "imported",
            "durationMs": 60000,
            "hasAudio": true,
            "codec": "mp4a"
        }]));
        assert!(manifest_is_valid(&valid), "audio ext {ext} should be valid");

        let over = manifest_with_media(json!([{
            "hash": HASH_B,
            "kind": "audio",
            "ext": ext,
            "mime": "audio/mpeg",
            "bytes": AUDIO_CAP + 1,
            "width": 0,
            "height": 0,
            "source": "imported"
        }]));
        assert!(!manifest_is_valid(&over), "audio over 512 MiB must fail");
    }
}

#[test]
fn derived_source_is_accepted_and_unsupported_video_containers_are_rejected() {
    let derived = manifest_with_media(json!([{
        "hash": HASH_C,
        "kind": "image",
        "ext": "jpg",
        "mime": "image/jpeg",
        "bytes": 24000,
        "width": 480,
        "height": 270,
        "source": "derived"
    }]));
    assert!(manifest_is_valid(&derived));

    for bad_ext in ["webm", "mkv", "avi", "ogg"] {
        let bad = manifest_with_media(json!([{
            "hash": HASH_A,
            "kind": "video",
            "ext": bad_ext,
            "mime": "video/webm",
            "bytes": 1024,
            "width": 640,
            "height": 360,
            "source": "imported"
        }]));
        assert!(
            !manifest_is_valid(&bad),
            "unsupported ext {bad_ext} must fail"
        );
    }
}

#[test]
fn mismatched_kind_and_extension_is_rejected() {
    let video_as_image = manifest_with_media(json!([{
        "hash": HASH_A,
        "kind": "image",
        "ext": "mp4",
        "mime": "video/mp4",
        "bytes": 1024,
        "width": 1920,
        "height": 1080,
        "source": "imported"
    }]));
    assert!(!manifest_is_valid(&video_as_image));

    let image_as_video = manifest_with_media(json!([{
        "hash": HASH_A,
        "kind": "video",
        "ext": "png",
        "mime": "image/png",
        "bytes": 1024,
        "width": 100,
        "height": 100,
        "source": "imported"
    }]));
    assert!(!manifest_is_valid(&image_as_video));

    let bad_rotation = manifest_with_media(json!([{
        "hash": HASH_A,
        "kind": "video",
        "ext": "mp4",
        "mime": "video/mp4",
        "bytes": 1024,
        "width": 1920,
        "height": 1080,
        "source": "imported",
        "rotation": 45
    }]));
    assert!(!manifest_is_valid(&bad_rotation));
}

#[test]
fn schema_three_3d_motion_manifest_is_valid_while_unknown_schema_fails() {
    let mut v3 = manifest_with_media(json!([]));
    v3.schema = 3;
    assert!(manifest_is_valid(&v3));

    let mut v4 = manifest_with_media(json!([]));
    v4.schema = 4;
    assert!(!manifest_is_valid(&v4));
}
