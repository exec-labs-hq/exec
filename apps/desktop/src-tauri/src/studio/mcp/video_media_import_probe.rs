//! Worktree path confinement, AV stream probing, and waveform peak derivation for `video_media_import`.

use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use serde_json::json;

use crate::studio::{
    checked_file::Identity,
    deadline::Deadline,
    host::errors as host_errors,
    manifest,
    media_registry::{is_icloud_placeholder, mime as registry_mime},
    media_stream::StreamMeta,
    video::{
        commands::probe::probe_file_with_deadline,
        derive::{derived_root, ProbeFacts},
        helper::{resolve_helper_binary, run_helper, HelperConfig, HelperMode},
        job::cancel::CancelToken,
    },
};

const MAX_REL_FILE_BYTES: usize = 1024;

pub(in crate::studio::mcp) fn parse_worktree_relative_path(
    raw: &str,
) -> Result<PathBuf, ServiceError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_REL_FILE_BYTES || trimmed.contains('\0') {
        return Err(host_errors::invalid());
    }
    let path = Path::new(trimmed);
    if path.is_absolute() {
        return Err(host_errors::invalid());
    }
    let mut clean = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::Normal(part) if !part.is_empty() => clean.push(part),
            _ => return Err(host_errors::invalid()),
        }
    }
    if clean.as_os_str().is_empty() {
        return Err(host_errors::invalid());
    }
    Ok(clean)
}

pub(super) fn resolve_worktree_regular_file(
    worktree: &Path,
    rel: &Path,
) -> Result<(PathBuf, PathBuf, u64), ServiceError> {
    let bad = || {
        ServiceError::new(
            "unreadable_file",
            "This project file could not be read.",
            false,
        )
    };
    let canon_root = worktree.canonicalize().map_err(|_| bad())?;
    let candidate = canon_root.join(rel);
    if is_icloud_placeholder(&candidate) {
        return Err(bad());
    }
    let sym_meta = candidate
        .symlink_metadata()
        .map_err(|_| ServiceError::new("not_found", "That worktree file was not found.", false))?;
    if !sym_meta.is_file() || sym_meta.file_type().is_symlink() || sym_meta.len() == 0 {
        return Err(bad());
    }
    let expected_id = Identity::of(&sym_meta).map_err(|_| bad())?;
    let canon_parent = candidate
        .parent()
        .ok_or_else(bad)?
        .canonicalize()
        .map_err(|_| bad())?;
    if !canon_parent.starts_with(&canon_root) {
        return Err(host_errors::invalid());
    }
    let leaf = candidate.file_name().ok_or_else(bad)?;
    let canon_file = canon_parent.join(leaf);
    let check_meta = canon_file.symlink_metadata().map_err(|_| bad())?;
    if !check_meta.is_file()
        || check_meta.file_type().is_symlink()
        || Identity::of(&check_meta).ok() != Some(expected_id)
    {
        return Err(bad());
    }
    Ok((canon_parent, canon_file, check_meta.len()))
}

pub(super) async fn probe_av_stream(
    app_data_dir: &Path,
    canon_parent: &Path,
    canon_file: &Path,
    file_bytes: u64,
    deadline: Deadline,
) -> Result<(ProbeFacts, StreamMeta), ServiceError> {
    let probe_rem = deadline.remaining(HelperMode::Probe.default_deadline())?;
    let probe = probe_file_with_deadline(
        app_data_dir,
        canon_parent,
        canon_file,
        file_bytes,
        CancelToken::new(),
        Some(probe_rem),
    )
    .await
    .map_err(|_| {
        ServiceError::new(
            "unreadable_file",
            "This media file could not be probed.",
            false,
        )
    })?;
    let ext = canon_file
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .ok_or_else(host_errors::invalid)?;
    let _ = registry_mime(&ext).ok_or_else(host_errors::invalid)?;
    if file_bytes > manifest::max_bytes_for_kind(probe.kind) {
        return Err(ServiceError::new(
            "file_too_large",
            "This media file exceeds the size limit.",
            false,
        ));
    }
    let is_video = probe.kind == manifest::MediaKind::Video;
    let meta = StreamMeta {
        ext,
        source: "imported".into(),
        width: probe.width,
        height: probe.height,
        duration_ms: Some(probe.duration_ms),
        fps: probe.fps.filter(|fps| fps.is_finite() && *fps > 0.0),
        has_audio: Some(probe.has_audio),
        codec: probe.vcodec.clone().or_else(|| probe.acodec.clone()),
        rotation: is_video.then_some(probe.rotation),
        vfr: is_video.then_some(probe.vfr),
        bitrate_kbps: probe.bitrate_kbps,
    };
    Ok((probe, meta))
}

pub(super) async fn derive_peaks_sync(
    app_data_dir: &Path,
    project_dir: &Path,
    blob_path: &Path,
    hash: &str,
    deadline: Deadline,
) -> Result<(), ServiceError> {
    let peaks_dir = derived_root(project_dir).join(hash);
    std::fs::create_dir_all(&peaks_dir).map_err(|_| host_errors::unavailable())?;
    if peaks_dir.join("peaks-v1.bin").is_file() {
        return Ok(());
    }
    let in_root = blob_path
        .parent()
        .ok_or_else(host_errors::unavailable)?
        .canonicalize()
        .map_err(|_| host_errors::unavailable())?;
    let out_root = peaks_dir
        .canonicalize()
        .map_err(|_| host_errors::unavailable())?;
    let (in_canon, out_canon) = (
        in_root.join(blob_path.file_name().ok_or_else(host_errors::unavailable)?),
        out_root.join("peaks-v1.bin"),
    );
    let cfg = HelperConfig::new(
        resolve_helper_binary().map_err(|_| host_errors::unavailable())?,
        app_data_dir.to_path_buf(),
    );
    let _ = deadline.remaining(Duration::from_secs(20))?;
    run_helper(
        &cfg,
        &format!("mcp-peaks-{}", &hash[..8]),
        HelperMode::Derive,
        json!({
            "v": 1, "roots": [in_root.to_string_lossy()], "outDir": out_root.to_string_lossy(),
            "recipe": "peaks-v1", "path": in_canon.to_string_lossy(), "out": out_canon.to_string_lossy(),
        }),
        CancelToken::new(),
        |_| {},
    )
    .await
    .map(|_| ())
    .map_err(|_| host_errors::unavailable())
}
