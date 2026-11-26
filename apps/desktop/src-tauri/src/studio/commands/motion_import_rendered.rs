//! Native admission and probing for a rendered video from a picked motion folder.
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::{errors_helper::safe_relative_path, source::PickedSource, stage::SettledStage};
use crate::studio::{
    authority,
    checked_file::CheckedFile,
    deadline::Deadline,
    file_io,
    host::errors,
    manifest::{self, MediaKind},
    media_stream::{install_open_stream_at, StreamMeta},
    state::StudioState,
    video::{
        commands::probe::probe_file_with_deadline, helper::HelperError, job::cancel::CancelToken,
    },
};

pub(super) fn rendered_path(path: &str) -> Option<&str> {
    let path = safe_relative_path(path)?;
    let name = path.strip_prefix("renders/")?;
    (!name.starts_with('.')
        && !name.contains('/')
        && Path::new(name)
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("mp4")))
    .then_some(path)
}

pub(super) fn validate_path(value: Option<String>) -> Result<Option<String>, ServiceError> {
    if value
        .as_deref()
        .is_some_and(|path| rendered_path(path).is_none())
    {
        return Err(errors::invalid());
    }
    Ok(value)
}

fn unreadable() -> ServiceError {
    ServiceError::new(
        "motion_import_invalid",
        "The rendered video could not be opened. Check the file and try again.",
        false,
    )
}

pub(super) async fn stage(
    state: &Arc<StudioState>,
    grant: &authority::Grant,
    deadline: Deadline,
    source: &PickedSource,
    stage: Arc<SettledStage>,
    relative: &str,
) -> Result<Value, ServiceError> {
    let (picked, path) = (source.clone(), PathBuf::from(relative));
    let epoch = grant.local_epoch;
    let check_state = state.clone();
    let worker_stage = stage.clone();
    let (blob, mut media) = state
        .blocking(deadline, Duration::from_secs(42), move || {
            worker_stage.verify()?;
            picked.recheck()?;
            let source = CheckedFile::open(
                &picked.path,
                &path,
                manifest::VIDEO_MAX_BYTES as usize,
                None,
            )
            .map_err(|_| unreadable())?;
            let directory = worker_stage.path().join("project");
            std::fs::create_dir(&directory).map_err(|_| errors::unavailable())?;
            let directory = file_io::directory(&directory, false)?;
            let file = source.open_stream()?;
            let media = install_open_stream_at(
                &directory,
                file,
                MediaKind::Video,
                stream_meta(),
                manifest::VIDEO_MAX_BYTES,
                None,
                || {
                    deadline.remaining(Duration::from_secs(42))?;
                    check_state.require_epoch(epoch)?;
                    picked.recheck()
                },
            )?;
            source.verify().map_err(|_| unreadable())?;
            let blob = directory
                .join("media")
                .join(&media.hash[..2])
                .join(format!("{}.mp4", media.hash));
            Ok((blob, media))
        })
        .await?;
    let probe = probe_file_with_deadline(
        &state.app_data_dir,
        blob.parent().ok_or_else(unreadable)?,
        &blob,
        media.bytes,
        CancelToken::new(),
        Some(deadline.remaining(Duration::from_secs(20))?),
    )
    .await
    .map_err(|error| match error {
        HelperError::DeadlineExceeded { .. } => errors::timeout(),
        _ => unreadable(),
    })?;
    if probe.kind != MediaKind::Video
        || probe.width == 0
        || probe.height == 0
        || probe.duration_ms == 0
    {
        return Err(unreadable());
    }
    state.require_epoch(epoch)?;
    media.width = probe.width;
    media.height = probe.height;
    media.duration_ms = Some(probe.duration_ms);
    media.fps = probe.fps.filter(|fps| fps.is_finite() && *fps > 0.0);
    media.has_audio = Some(probe.has_audio);
    media.rotation = Some(probe.rotation);
    media.vfr = Some(probe.vfr);
    media.bitrate_kbps = probe.bitrate_kbps;
    let title = Path::new(relative)
        .file_stem()
        .and_then(|name| name.to_str())
        .ok_or_else(unreadable)?;
    Ok(json!({"stageDirectory": stage.path(), "title": title, "media": media}))
}

fn stream_meta() -> StreamMeta {
    StreamMeta {
        ext: "mp4".into(),
        source: "imported".into(),
        width: 0,
        height: 0,
        duration_ms: None,
        fps: None,
        has_audio: None,
        codec: None,
        rotation: None,
        vfr: None,
        bitrate_kbps: None,
    }
}
