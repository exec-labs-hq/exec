//! Native video and audio import helper: safe path validation, `exec-media probe`, streaming install, and derive queueing.
use std::path::Path;
use std::sync::Arc;

use exec_domain::reliability::ServiceError;

#[path = "media_derive.rs"]
mod media_derive;
use super::probe::{probe_file_with_deadline, validate_av_source};
use crate::studio::{
    file_job::FileJob,
    host::errors,
    import_diagnostics::ImportIssue,
    manifest::{self, MediaKind},
    media_registry::{
        has_supported_audio_extension, has_supported_video_extension,
        is_unsupported_video_extension,
    },
    media_stream::{self, StreamMeta},
    video::{
        derive::ProbeFacts,
        helper::{HelperError, HelperMode},
        job::cancel::CancelToken,
    },
};
use media_derive::register_and_enqueue;
pub(in crate::studio) use media_derive::{
    enqueue_audio_peaks_for_manifest, ensure_project_audio_peaks_derived, remember_and_derive_audio,
};
pub const UNSUPPORTED_VIDEO_MESSAGE: &str =
    "Exec can't read this video format. Convert it to MP4 or MOV and add it again.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ImportKind {
    Image,
    Media,
    UnsupportedVideo,
}

pub(crate) fn classify_import_path(path: &Path) -> ImportKind {
    if has_supported_video_extension(path) || has_supported_audio_extension(path) {
        ImportKind::Media
    } else if is_unsupported_video_extension(path) {
        ImportKind::UnsupportedVideo
    } else {
        ImportKind::Image
    }
}

pub(crate) struct ImportedAv {
    pub(crate) media: manifest::Media,
    #[allow(dead_code)]
    pub(crate) probe: ProbeFacts,
}

pub(crate) enum ImportAvError {
    Issue(Box<(ServiceError, ImportIssue)>),
    Fatal(ServiceError),
}

fn unsupported_video_err(path: &Path) -> ImportAvError {
    ImportAvError::Issue(Box::new((
        ServiceError::new("unsupported_video_format", UNSUPPORTED_VIDEO_MESSAGE, false),
        ImportIssue::unsupported_video_format(Some(path)),
    )))
}

pub(super) fn unreadable_err(path: &Path) -> ImportAvError {
    ImportAvError::Issue(Box::new((
        ServiceError::new(
            "unreadable_file",
            "This media file could not be read.",
            false,
        ),
        ImportIssue::unreadable_file(Some(path)),
    )))
}

pub(super) fn too_large_err(path: &Path, bytes: u64, kind: MediaKind) -> ImportAvError {
    let max_bytes = manifest::max_bytes_for_kind(kind);
    let label = kind.as_str();
    let max_mib = max_bytes / (1024 * 1024);
    ImportAvError::Issue(Box::new((
        ServiceError::new(
            "file_too_large",
            format!("This {label} file exceeds the {max_mib} MB maximum limit."),
            false,
        ),
        ImportIssue::media_too_large(Some(path), bytes, label, max_bytes),
    )))
}

pub(in crate::studio) async fn import_av_into_batch(
    job: &Arc<FileJob>,
    path: &Path,
    allow_audio: bool,
    hashes: &mut Vec<String>,
    issues: &mut Vec<ImportIssue>,
    first_err: &mut Option<ServiceError>,
) -> Result<(), crate::studio::import_diagnostics::ImportFailure> {
    match import_av_media(job, path, allow_audio).await {
        Ok(imported) => hashes.push(imported.media.hash),
        Err(ImportAvError::Issue(boxed)) => {
            let (error, issue) = *boxed;
            issues.push(issue);
            if first_err.is_none() {
                *first_err = Some(error);
            }
        }
        Err(ImportAvError::Fatal(error)) => return Err(error.into()),
    }
    Ok(())
}

fn audio_requires_editor(path: &Path) -> ImportAvError {
    ImportAvError::Issue(Box::new((
        ServiceError::new(
            "audio_requires_editor",
            "Add audio to an Editor timeline.",
            false,
        ),
        ImportIssue::audio_requires_editor(path),
    )))
}

async fn import_av_media(
    job: &Arc<FileJob>,
    path: &Path,
    allow_audio: bool,
) -> Result<ImportedAv, ImportAvError> {
    if classify_import_path(path) == ImportKind::UnsupportedVideo {
        return Err(unsupported_video_err(path));
    }
    if !allow_audio && has_supported_audio_extension(path) {
        return Err(audio_requires_editor(path));
    }
    let (parent, canonical, file_bytes) = validate_av_source(path)?;
    let remaining = job
        .deadline
        .remaining(HelperMode::Probe.default_deadline())
        .map_err(ImportAvError::Fatal)?;
    job.check_effect().map_err(ImportAvError::Fatal)?;
    let cancel = CancelToken::new();
    let probe_fut = probe_file_with_deadline(
        &job.state.app_data_dir,
        &parent,
        &canonical,
        file_bytes,
        cancel.clone(),
        Some(remaining),
    );
    tokio::pin!(probe_fut);
    let probe_res = tokio::select! {
        biased;
        _ = job.operation.cancelled() => {
            cancel.cancel();
            let _ = (&mut probe_fut).await;
            return Err(ImportAvError::Fatal(errors::unavailable()));
        }
        res = &mut probe_fut => res,
    };
    let probe = match probe_res {
        Ok(facts) => facts,
        Err(HelperError::HelperReported { code, .. })
            if matches!(code.as_str(), "unsupported_format" | "no_video_track") =>
        {
            return Err(unsupported_video_err(path));
        }
        Err(HelperError::Cancelled { .. }) => {
            return Err(ImportAvError::Fatal(errors::unavailable()));
        }
        Err(HelperError::DeadlineExceeded { .. }) => {
            return Err(ImportAvError::Fatal(errors::timeout()));
        }
        Err(_) => return Err(unreadable_err(path)),
    };

    if !matches!(probe.kind, MediaKind::Video | MediaKind::Audio) {
        return Err(unsupported_video_err(path));
    }
    if !allow_audio && probe.kind == MediaKind::Audio {
        return Err(audio_requires_editor(path));
    }
    if file_bytes > manifest::max_bytes_for_kind(probe.kind) {
        return Err(too_large_err(path, file_bytes, probe.kind));
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .filter(|e| manifest::media_reference(&"0".repeat(40), e) == Some(probe.kind))
        .ok_or_else(|| unsupported_video_err(path))?;

    let meta = StreamMeta {
        ext,
        source: "imported".into(),
        width: probe.width,
        height: probe.height,
        duration_ms: Some(probe.duration_ms),
        fps: probe.fps.filter(|fps| fps.is_finite() && *fps > 0.0),
        has_audio: Some(probe.has_audio),
        codec: probe.vcodec.clone().or_else(|| probe.acodec.clone()),
        rotation: (probe.kind == MediaKind::Video).then_some(probe.rotation),
        vfr: (probe.kind == MediaKind::Video).then_some(probe.vfr),
        bitrate_kbps: probe.bitrate_kbps,
    };
    let kind = probe.kind;
    let stream_path = canonical.clone();
    let media = job
        .blocking(move |job| {
            media_stream::install_stream(&job.project, &stream_path, kind, meta, || {
                job.check_effect()
            })
        })
        .await
        .map_err(ImportAvError::Fatal)?;

    register_and_enqueue(job, &media, &probe).await?;
    Ok(ImportedAv { media, probe })
}
