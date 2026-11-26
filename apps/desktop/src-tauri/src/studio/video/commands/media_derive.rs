//! Host media registration and derive-queue dispatch with live `Weak<Project>` protection.
use std::collections::HashSet;
use std::path::Path;
use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::ImportAvError;
use crate::studio::{
    file_io,
    file_job::FileJob,
    host::errors,
    manifest,
    state::{Project, StudioState},
    video::derive::{
        cache_cap_from_mb, derived_root, recipe_status, recipes_for_media, DeriveJob, DeriveRecipe,
        DeriveState, LiveHashesCallback, ProbeFacts,
    },
};

pub(crate) fn project_live_hashes(project: &Arc<Project>) -> LiveHashesCallback {
    let weak = Arc::downgrade(project);
    Arc::new(move || {
        weak.upgrade()
            .and_then(|proj| {
                proj.media
                    .lock()
                    .ok()
                    .map(|table| table.keys().cloned().collect())
            })
            .unwrap_or_default()
    })
}

pub(super) async fn register_and_enqueue(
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
    file_io::directory(&job.project.directory, false).map_err(ImportAvError::Fatal)?;
    let referenced: Arc<HashSet<String>> = {
        let mut table = job
            .project
            .media
            .lock()
            .map_err(|_| ImportAvError::Fatal(errors::unavailable()))?;
        table.insert(media.hash.clone(), media.clone());
        Arc::new(table.keys().cloned().collect())
    };
    let blob_path = job
        .project
        .directory
        .join("media")
        .join(&media.hash[..2])
        .join(format!("{}.{}", media.hash, media.ext));
    let root = derived_root(&job.project.directory);
    let cap_bytes = cache_cap_from_mb(read_cache_cap_mb(&job.state.app_data_dir));
    let live_hashes = project_live_hashes(&job.project);
    for recipe in recipes_for_media(probe) {
        job.state.derive.enqueue(DeriveJob {
            project_id: job.project.id.clone(),
            derived_root: root.clone(),
            source_path: blob_path.clone(),
            hash: media.hash.clone(),
            recipe,
            cap_bytes,
            referenced_hashes: referenced.clone(),
            live_hashes: Some(live_hashes.clone()),
        });
    }
    Ok(())
}

pub(in crate::studio) fn remember_and_derive_audio(
    state: &StudioState,
    project: &Arc<Project>,
    media: manifest::Media,
) -> Result<(), ServiceError> {
    file_io::directory(&project.directory, false)?;
    let hash = media.hash.clone();
    let blob_path = project
        .directory
        .join("media")
        .join(&hash[..2])
        .join(format!("{hash}.{}", media.ext));
    let referenced_hashes: Arc<HashSet<String>> = {
        let mut table = project.media.lock().map_err(|_| errors::unavailable())?;
        table.insert(hash.clone(), media);
        Arc::new(table.keys().cloned().collect())
    };
    let cap_bytes = cache_cap_from_mb(read_cache_cap_mb(&state.app_data_dir));
    state.derive.enqueue(DeriveJob {
        project_id: project.id.clone(),
        derived_root: derived_root(&project.directory),
        source_path: blob_path,
        hash,
        recipe: DeriveRecipe::PeaksV1,
        cap_bytes,
        referenced_hashes,
        live_hashes: Some(project_live_hashes(project)),
    });
    Ok(())
}

/// Queues missing waveforms for a project the caller may write. View-only projects are never
/// touched, the filesystem checks run on bounded blocking I/O, and one hash snapshot is shared
/// by every queued job. The epoch is re-checked immediately before each enqueue.
pub(in crate::studio) async fn ensure_project_audio_peaks_derived(
    state: &Arc<StudioState>,
    project: &Arc<Project>,
    deadline: crate::studio::deadline::Deadline,
) {
    if !project.root.is_editor() || project.grant.read_only {
        return;
    }
    let (state_for_io, project) = (state.clone(), project.clone());
    let _ = state
        .blocking(deadline, std::time::Duration::from_secs(10), move || {
            queue_missing_peaks(&state_for_io, &project);
            Ok(())
        })
        .await;
}

fn queue_missing_peaks(state: &StudioState, project: &Arc<Project>) {
    let (audio_hashes, referenced_hashes): (Vec<(String, String)>, Arc<HashSet<String>>) = {
        let Ok(table) = project.media.lock() else {
            return;
        };
        let audios = table
            .values()
            .filter(|m| m.resolved_kind() == manifest::MediaKind::Audio)
            .map(|m| (m.hash.clone(), m.ext.clone()))
            .collect();
        (audios, Arc::new(table.keys().cloned().collect()))
    };
    if audio_hashes.is_empty() {
        return;
    }
    let root = derived_root(&project.directory);
    let cap_bytes = cache_cap_from_mb(read_cache_cap_mb(&state.app_data_dir));
    let live_hashes = project_live_hashes(project);
    for (hash, ext) in audio_hashes {
        if recipe_status(&root, &hash, DeriveRecipe::PeaksV1) != DeriveState::Missing {
            continue;
        }
        let blob_path = project
            .directory
            .join("media")
            .join(&hash[..2])
            .join(format!("{hash}.{ext}"));
        let job = DeriveJob {
            project_id: project.id.clone(),
            derived_root: root.clone(),
            source_path: blob_path,
            hash,
            recipe: DeriveRecipe::PeaksV1,
            cap_bytes,
            referenced_hashes: referenced_hashes.clone(),
            live_hashes: Some(live_hashes.clone()),
        };
        if enqueue_current(state, project.grant.local_epoch, job).is_err() {
            return;
        }
    }
}

pub(in crate::studio) fn enqueue_audio_peaks_for_manifest(
    state: &StudioState,
    project_dir: &Path,
    manifest: &manifest::Manifest,
    epoch: u64,
) {
    let referenced_hashes: Arc<HashSet<String>> =
        Arc::new(manifest.media.iter().map(|m| m.hash.clone()).collect());
    let root = derived_root(project_dir);
    let cap_bytes = cache_cap_from_mb(read_cache_cap_mb(&state.app_data_dir));
    for media in &manifest.media {
        if media.resolved_kind() != manifest::MediaKind::Audio {
            continue;
        }
        let hash = media.hash.clone();
        if recipe_status(&root, &hash, DeriveRecipe::PeaksV1) != DeriveState::Missing {
            continue;
        }
        let blob_path = project_dir
            .join("media")
            .join(&hash[..2])
            .join(format!("{hash}.{}", media.ext));
        let job = DeriveJob {
            project_id: manifest.id.clone(),
            derived_root: root.clone(),
            source_path: blob_path,
            hash,
            recipe: DeriveRecipe::PeaksV1,
            cap_bytes,
            referenced_hashes: referenced_hashes.clone(),
            live_hashes: None,
        };
        if enqueue_current(state, epoch, job).is_err() {
            return;
        }
    }
}

fn enqueue_current(state: &StudioState, epoch: u64, job: DeriveJob) -> Result<(), ServiceError> {
    state.auth.commit_in_epoch(epoch, || {
        state.require_epoch(epoch)?;
        state.derive.enqueue(job);
        Ok(())
    })
}

fn read_cache_cap_mb(app_data_dir: &Path) -> Option<u64> {
    let settings_path = app_data_dir.join("studio-video-settings.json");
    let raw = std::fs::read_to_string(settings_path).ok()?;
    let value: Value = serde_json::from_str(&raw).ok()?;
    value.get("studio_video_cache_mb").and_then(Value::as_u64)
}
