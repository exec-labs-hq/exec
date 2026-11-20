//! Native video and audio import helper: safe path validation, `exec-media probe`, streaming install, and derive queueing.
use std::collections::HashSet;
use std::path::Path;
use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

pub(in crate::studio) use super::probe::probe_file;
use super::probe::validate_av_source;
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
        derive::{cache_cap_from_mb, derived_root, recipes_for_media, DeriveJob, ProbeFacts},
        helper::HelperError,
        job::cancel::CancelToken,
    },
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
    hashes: &mut Vec<String>,
    issues: &mut Vec<ImportIssue>,
    first_err: &mut Option<ServiceError>,
) -> Result<(), crate::studio::import_diagnostics::ImportFailure> {
    match import_av_media(job, path).await {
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

pub(in crate::studio) async fn import_av_media(
    job: &Arc<FileJob>,
    path: &Path,
) -> Result<ImportedAv, ImportAvError> {
    if classify_import_path(path) == ImportKind::UnsupportedVideo {
        return Err(unsupported_video_err(path));
    }
    let (parent, canonical, file_bytes) = validate_av_source(path)?;
    let probe = match probe_file(
        &job.state.app_data_dir,
        &parent,
        &canonical,
        file_bytes,
        CancelToken::new(),
    )
    .await
    {
        Ok(facts) => facts,
        Err(HelperError::HelperReported { code, .. })
            if matches!(code.as_str(), "unsupported_format" | "no_video_track") =>
        {
            return Err(unsupported_video_err(path));
        }
        Err(HelperError::Cancelled { .. }) => {
            return Err(ImportAvError::Fatal(errors::unavailable()));
        }
        Err(_) => return Err(unreadable_err(path)),
    };

    if !matches!(probe.kind, MediaKind::Video | MediaKind::Audio) {
        return Err(unsupported_video_err(path));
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

async fn register_and_enqueue(
    job: &Arc<FileJob>,
    media: &manifest::Media,
    probe: &ProbeFacts,
) -> Result<(), ImportAvError> {
    let mut reg_args = json!({
        "projectId": job.project.id,
        "hash": media.hash,
        "kind": probe.kind.as_str(),
        "ext": media.ext,
        "mime": media.mime,
        "bytes": media.bytes,
        "width": media.width,
        "height": media.height,
        "source": media.source,
    });
    if let Some(obj) = reg_args.as_object_mut() {
        if let Some(v) = media.duration_ms {
            obj.insert("durationMs".into(), json!(v));
        }
        if let Some(v) = media.fps {
            obj.insert("fps".into(), json!(v));
        }
        if let Some(v) = media.has_audio {
            obj.insert("hasAudio".into(), json!(v));
        }
        if let Some(v) = &media.codec {
            obj.insert("codec".into(), json!(v));
        }
        if let Some(v) = media.rotation {
            obj.insert("rotation".into(), json!(v));
        }
        if let Some(v) = media.vfr {
            obj.insert("vfr".into(), json!(v));
        }
        if let Some(v) = media.bitrate_kbps {
            obj.insert("bitrateKbps".into(), json!(v));
        }
    }
    let reply = job
        .call("media.register", reg_args)
        .await
        .map_err(ImportAvError::Fatal)?;
    if reply.as_object().is_none_or(|object| !object.is_empty()) {
        return Err(ImportAvError::Fatal(errors::unavailable()));
    }
    let referenced: HashSet<String> = {
        let mut table = job
            .project
            .media
            .lock()
            .map_err(|_| ImportAvError::Fatal(errors::unavailable()))?;
        table.insert(media.hash.clone(), media.clone());
        table.keys().cloned().collect()
    };
    let blob_path = job
        .project
        .directory
        .join("media")
        .join(&media.hash[..2])
        .join(format!("{}.{}", media.hash, media.ext));
    let root = derived_root(&job.project.directory);
    let cap_bytes = cache_cap_from_mb(read_cache_cap_mb(&job.state.app_data_dir));
    for recipe in recipes_for_media(probe) {
        job.state.derive.enqueue(DeriveJob {
            project_id: job.project.id.clone(),
            derived_root: root.clone(),
            source_path: blob_path.clone(),
            hash: media.hash.clone(),
            recipe,
            cap_bytes,
            referenced_hashes: referenced.clone(),
        });
    }
    Ok(())
}

fn read_cache_cap_mb(app_data_dir: &Path) -> Option<u64> {
    let settings_path = app_data_dir.join("studio-video-settings.json");
    let raw = std::fs::read_to_string(settings_path).ok()?;
    let value: Value = serde_json::from_str(&raw).ok()?;
    value.get("studio_video_cache_mb").and_then(Value::as_u64)
}
