//! Source validation and `exec-media probe` invocation for native video/audio imports.
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;

use super::media::{too_large_err, unreadable_err, ImportAvError};
use crate::studio::{
    checked_file::Identity,
    import_diagnostics::ImportIssue,
    manifest::{self, MediaKind},
    media_registry::{is_icloud_placeholder, MAX_PATH_BYTES},
    video::{
        derive::ProbeFacts,
        helper::{resolve_helper_binary, run_helper, HelperConfig, HelperError, HelperMode},
        job::cancel::CancelToken,
    },
};

pub(super) fn validate_av_source(path: &Path) -> Result<(PathBuf, PathBuf, u64), ImportAvError> {
    if !path.is_absolute() || path.to_str().is_none_or(|s| s.len() > MAX_PATH_BYTES) {
        return Err(unreadable_err(path));
    }
    if is_icloud_placeholder(path) {
        return Err(ImportAvError::Issue(Box::new((
            exec_domain::reliability::ServiceError::new(
                "cloud_not_downloaded",
                "This file is stored in iCloud and has not been downloaded to this Mac yet.",
                false,
            ),
            ImportIssue::cloud_not_downloaded(Some(path)),
        ))));
    }
    let meta = path.symlink_metadata().map_err(|_| unreadable_err(path))?;
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() == 0 {
        return Err(unreadable_err(path));
    }
    if meta.len() > manifest::VIDEO_MAX_BYTES {
        return Err(too_large_err(path, meta.len(), MediaKind::Video));
    }
    let expected = Identity::of(&meta).map_err(|_| unreadable_err(path))?;
    let parent = path
        .parent()
        .ok_or_else(|| unreadable_err(path))?
        .canonicalize()
        .map_err(|_| unreadable_err(path))?;
    let name = path.file_name().ok_or_else(|| unreadable_err(path))?;
    let canonical = parent.join(name);
    let leaf_meta = canonical
        .symlink_metadata()
        .map_err(|_| unreadable_err(path))?;
    if leaf_meta.file_type().is_symlink()
        || !leaf_meta.is_file()
        || Identity::of(&leaf_meta).ok() != Some(expected)
    {
        return Err(unreadable_err(path));
    }
    Ok((parent, canonical, leaf_meta.len()))
}

pub(in crate::studio) async fn probe_file(
    app_data_dir: &Path,
    parent: &Path,
    canonical: &Path,
    bytes: u64,
    cancel: CancelToken,
) -> Result<ProbeFacts, HelperError> {
    probe_file_with_deadline(app_data_dir, parent, canonical, bytes, cancel, None).await
}

pub(in crate::studio) async fn probe_file_with_deadline(
    app_data_dir: &Path,
    parent: &Path,
    canonical: &Path,
    bytes: u64,
    cancel: CancelToken,
    deadline_override: Option<Duration>,
) -> Result<ProbeFacts, HelperError> {
    let executable = resolve_helper_binary()?;
    let mut config = HelperConfig::new(executable, app_data_dir.to_path_buf());
    config.deadline_override = deadline_override;
    let job_id = format!("probe-{}", uuid::Uuid::new_v4());
    let request = json!({
        "v": 1,
        "roots": [parent.to_string_lossy()],
        "path": canonical.to_string_lossy(),
    });
    let out = run_helper(&config, &job_id, HelperMode::Probe, request, cancel, |_| {}).await?;
    parse_probe_result(&out.result, bytes).ok_or_else(|| HelperError::InvalidResult {
        message: "probe result missing required fields".into(),
        stderr_tail: out.stderr_tail,
    })
}

pub(crate) fn parse_probe_result(value: &Value, bytes: u64) -> Option<ProbeFacts> {
    let kind = match value.get("kind")?.as_str()? {
        "video" => MediaKind::Video,
        "audio" => MediaKind::Audio,
        "image" => MediaKind::Image,
        _ => return None,
    };
    Some(ProbeFacts {
        kind,
        duration_ms: value.get("durationMs").and_then(Value::as_u64).unwrap_or(0),
        width: value.get("width").and_then(Value::as_u64).unwrap_or(0),
        height: value.get("height").and_then(Value::as_u64).unwrap_or(0),
        fps: value.get("fps").and_then(Value::as_f64),
        has_audio: value
            .get("hasAudio")
            .and_then(Value::as_bool)
            .unwrap_or(kind == MediaKind::Audio),
        vcodec: value
            .get("vcodec")
            .and_then(Value::as_str)
            .map(str::to_owned),
        acodec: value
            .get("acodec")
            .and_then(Value::as_str)
            .map(str::to_owned),
        rotation: value
            .get("rotation")
            .and_then(Value::as_u64)
            .and_then(|v| u16::try_from(v).ok())
            .unwrap_or(0),
        bitrate_kbps: value.get("bitrateKbps").and_then(Value::as_u64),
        vfr: value.get("vfr").and_then(Value::as_bool).unwrap_or(false),
        bytes,
    })
}
