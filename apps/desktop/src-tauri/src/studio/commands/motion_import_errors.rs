//! Typed error mapping, safe path/scene formatting, and input validation for motion import.
use std::path::Path;

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

const MAX_RELATIVE_PATH_BYTES: usize = 180;
const MAX_SCENE_ID_BYTES: usize = 64;

pub(super) fn refused_source() -> ServiceError {
    ServiceError::new(
        "invalid_arguments",
        "Choose the motion folder again with the folder picker.",
        false,
    )
}

pub(super) fn failed_import() -> ServiceError {
    ServiceError::new(
        "unsupported_capability",
        "This folder could not be imported. Choose a folder with a supported motion project.",
        false,
    )
}

pub(super) fn validate_request_id(raw: Option<String>) -> Result<Option<String>, ServiceError> {
    let Some(value) = raw else {
        return Ok(None);
    };
    let valid = (8..=64).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if !valid {
        return Err(ServiceError::new(
            "invalid_arguments",
            "Invalid import request identifier.",
            false,
        ));
    }
    Ok(Some(value))
}

pub(super) fn validate_snapshot_hash(raw: Option<String>) -> Result<Option<String>, ServiceError> {
    let Some(value) = raw else {
        return Ok(None);
    };
    let valid = (16..=64).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_hexdigit());
    if !valid {
        return Err(ServiceError::new(
            "invalid_arguments",
            "Invalid motion inspection snapshot hash.",
            false,
        ));
    }
    Ok(Some(value))
}

pub(super) fn safe_relative_path(raw: &str) -> Option<&str> {
    if raw.is_empty()
        || raw.len() > MAX_RELATIVE_PATH_BYTES
        || raw.starts_with('/')
        || raw.starts_with('\\')
        || raw.contains('\\')
        || raw.contains(':')
        || raw.bytes().any(|b| b < 0x20 || b == 0x7f)
    {
        return None;
    }
    if raw
        .split('/')
        .any(|seg| seg.is_empty() || seg == "." || seg == "..")
    {
        return None;
    }
    Some(raw)
}

pub(super) fn safe_scene_id(raw: &str) -> Option<&str> {
    if raw.is_empty()
        || raw.len() > MAX_SCENE_ID_BYTES
        || !raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return None;
    }
    Some(raw)
}

pub(super) fn import_error(reply: &Value) -> ServiceError {
    let (code, base, retryable) = match reply.get("reason").and_then(Value::as_str) {
        Some("scene_count") => (
            "motion_import_scene_count",
            "This project contains multiple composition mounts. Import a folder with one scene.",
            false,
        ),
        Some("unsupported") => (
            "motion_import_unsupported",
            "This motion project uses a feature Exec cannot import yet. Choose a folder with supported local assets.",
            false,
        ),
        Some("missing") => (
            "motion_import_missing",
            "Choose a folder with an index.html motion project or a motion.md guide package.",
            false,
        ),
        Some("missing_asset") => (
            "motion_import_missing_asset",
            "A referenced asset is missing from this motion folder.",
            false,
        ),
        Some("invalid") => (
            "motion_import_invalid",
            "This motion project or guide could not be read. Check its files and try again.",
            false,
        ),
        Some("cycle") => (
            "motion_import_cycle",
            "This motion project contains a circular scene reference.",
            false,
        ),
        Some("stale_source") => (
            "motion_import_stale_source",
            "Files in this motion folder changed after inspection. Inspect the folder again before importing.",
            false,
        ),
        Some("timeout") => (
            "timeout",
            "Inspecting or importing this motion folder timed out. Try again.",
            true,
        ),
        _ => return failed_import(),
    };
    let scene = reply
        .get("sceneId")
        .and_then(Value::as_str)
        .and_then(safe_scene_id);
    let path = reply
        .get("relativePath")
        .and_then(Value::as_str)
        .and_then(safe_relative_path);
    let message = match (scene, path) {
        (Some(scene), Some(path)) => format!("{base} (scene {scene}, file {path})"),
        (Some(scene), None) => format!("{base} (scene {scene})"),
        (None, Some(path)) => format!("{base} (file {path})"),
        (None, None) => base.to_owned(),
    };
    ServiceError::new(code, message, retryable)
}

pub(super) fn rendered_fallback(reply: &Value) -> Option<&str> {
    reply
        .pointer("/renderedFallback/relativePath")
        .and_then(Value::as_str)
        .and_then(super::rendered::rendered_path)
}

pub(super) fn import_failure(reply: &Value) -> Result<Value, ServiceError> {
    let error = import_error(reply);
    match rendered_fallback(reply) {
        Some(path) => {
            tracing::warn!(target: "motion-import", code = %error.code, "editable motion import offered rendered recovery");
            Ok(
                json!({ "kind": "error", "error": error, "renderedFallback": {"relativePath": path} }),
            )
        }
        None => Err(error),
    }
}

/// A Host failure never carries a path from this device.
pub(super) fn sanitize(mut error: ServiceError, paths: &[&Path]) -> ServiceError {
    let leaks = paths
        .iter()
        .any(|path| error.message.contains(&*path.to_string_lossy()));
    if leaks || error.message.contains('/') || error.message.contains('\\') {
        error.message = failed_import().message;
    }
    error
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forwards_only_rendered_mp4_paths_in_typed_failures() {
        let reply = |relative_path: &str| {
            json!({
                "kind": "error",
                "reason": "unsupported",
                "renderedFallback": { "relativePath": relative_path }
            })
        };
        let result = import_failure(&reply("renders/final.MP4")).unwrap();
        assert_eq!(result["error"]["code"], "motion_import_unsupported");
        assert_eq!(
            result["renderedFallback"]["relativePath"],
            "renders/final.MP4"
        );
        for path in [
            "final.mp4",
            "renders/sub/final.mp4",
            "/tmp/final.mp4",
            "renders/.cache.mp4",
        ] {
            assert!(import_failure(&reply(path)).is_err());
        }
    }

    #[test]
    fn includes_safe_relative_path_and_scene_id_and_drops_unsafe_paths() {
        let safe = import_error(&json!({
            "kind": "error",
            "reason": "missing_asset",
            "sceneId": "scene_intro-1",
            "relativePath": "assets/fonts/inter.woff2"
        }));
        assert_eq!(safe.code, "motion_import_missing_asset");
        assert!(!safe.retryable);
        assert!(safe.message.contains("scene scene_intro-1"));
        assert!(safe.message.contains("file assets/fonts/inter.woff2"));

        for bad_path in [
            "/Users/alice/secret/hero.png",
            "../secret.png",
            "assets/../secret.png",
            "C:\\Users\\alice\\hero.png",
            "assets\\hero.png",
            "file:///etc/passwd",
        ] {
            let err = import_error(&json!({
                "kind": "error",
                "reason": "missing_asset",
                "relativePath": bad_path
            }));
            assert!(!err.message.contains("alice"), "leaked for {bad_path}");
            assert!(!err.message.contains("secret"), "leaked for {bad_path}");
            assert!(!err.message.contains("passwd"), "leaked for {bad_path}");
        }
    }

    #[test]
    fn maps_typed_error_reasons_and_retryability() {
        let missing_asset = import_error(&json!({"kind": "error", "reason": "missing_asset"}));
        assert_eq!(missing_asset.code, "motion_import_missing_asset");
        assert!(!missing_asset.retryable);

        let cycle = import_error(&json!({"kind": "error", "reason": "cycle", "sceneId": "s2"}));
        assert_eq!(cycle.code, "motion_import_cycle");
        assert!(cycle.message.contains("scene s2"));
        assert!(!cycle.retryable);

        let stale = import_error(&json!({"kind": "error", "reason": "stale_source"}));
        assert_eq!(stale.code, "motion_import_stale_source");
        assert!(!stale.retryable);

        let timeout = import_error(&json!({"kind": "error", "reason": "timeout"}));
        assert_eq!(timeout.code, "timeout");
        assert!(timeout.retryable);
    }

    #[test]
    fn sanitize_strips_absolute_and_device_paths() {
        let source = Path::new("/Users/alice/Projects/demo");
        let leaked = ServiceError::new(
            "unavailable",
            "ENOENT /Users/alice/Projects/demo/a.png",
            false,
        );
        let cleaned = sanitize(leaked, &[source]);
        assert!(!cleaned.message.contains("/Users"));
        assert!(!cleaned.message.contains("alice"));

        let win = ServiceError::new("unavailable", "Bad path C:\\Users\\demo\\a.png", false);
        assert!(!sanitize(win, &[]).message.contains('\\'));
    }

    #[test]
    fn validates_request_id_and_snapshot_hash() {
        assert!(validate_request_id(None).unwrap().is_none());
        assert_eq!(
            validate_request_id(Some("req_1234-abcd".into()))
                .unwrap()
                .as_deref(),
            Some("req_1234-abcd")
        );
        assert!(validate_request_id(Some("short".into())).is_err());
        assert!(validate_request_id(Some("bad/id/1234".into())).is_err());

        assert!(validate_snapshot_hash(None).unwrap().is_none());
        assert!(validate_snapshot_hash(Some("0123456789abcdef0123".into())).is_ok());
        assert!(validate_snapshot_hash(Some("0123456789abcde".into())).is_err());
        assert!(validate_snapshot_hash(Some("zzzzzzzzzzzzzzzz".into())).is_err());
    }
}
