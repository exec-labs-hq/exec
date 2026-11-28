//! `video_media_import`: import a worktree-confined `.glb`, audio, image, or video file into an Editor project.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use exec_daemon::wire::WireToolContext;
use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::tool::ToolOutput;
use serde_json::{json, Map, Value};

#[path = "video_media_import_probe.rs"]
mod probe;

use super::authority_call::Recheck;
use super::host_call::{open_video, verify_run, Failure};
use super::video_call::check_write_allowed;
use crate::studio::{
    checked_file::CheckedFile,
    commands::{call_checked, install_glb_blob_for_mcp},
    deadline::Deadline,
    host::errors as host_errors,
    media_files,
    media_registry::{
        has_supported_audio_extension, has_supported_image_extension,
        has_supported_video_extension, MAX_FILE_BYTES,
    },
    media_scheme::motion3d::MAX_GLB_BLOB_BYTES,
    media_stream,
    state::StudioState,
    video::motion3d_component,
};
pub(super) use probe::parse_worktree_relative_path;

pub(in crate::studio::mcp) async fn run(
    state: &Arc<StudioState>,
    session: &str,
    context: &WireToolContext,
    args: &Map<String, Value>,
    deadline: Deadline,
    epoch: u64,
    slot: &mut Option<Recheck>,
) -> Result<ToolOutput, Failure> {
    let rel_path = parse_worktree_relative_path(
        args.get("file")
            .and_then(Value::as_str)
            .ok_or_else(host_errors::invalid)?,
    )?;
    let opened = open_video(state, session, context, args, deadline, epoch, slot).await?;
    check_write_allowed(opened.grant.read_only)?;
    if let Some(run_id) = args.get("run_id").and_then(Value::as_str) {
        verify_run(&opened.project, run_id, &opened.authority)?;
    }
    let (worktree, rel_clone) = (opened.grant.worktree.clone(), rel_path.clone());
    let (canon_parent, canon_file, file_bytes) = state
        .blocking(deadline, Duration::from_secs(10), move || {
            probe::resolve_worktree_regular_file(&worktree, &rel_clone)
        })
        .await?;
    let is_glb = canon_file
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("glb"));
    if is_glb {
        motion3d_component::check_enabled()?;
        if file_bytes > MAX_GLB_BLOB_BYTES as u64 {
            return Err(ServiceError::new(
                "file_too_large",
                "This 3D model exceeds the 32 MB limit.",
                false,
            )
            .into());
        }
        let dir = opened.project.directory.clone();
        let leaf = PathBuf::from(canon_file.file_name().ok_or_else(host_errors::invalid)?);
        let (hash, len) = state
            .blocking(deadline, Duration::from_secs(15), move || {
                let bytes = CheckedFile::open(&canon_parent, &leaf, MAX_GLB_BLOB_BYTES, None)?
                    .read(MAX_GLB_BLOB_BYTES)?;
                let hash = install_glb_blob_for_mcp(&dir, &bytes)?;
                Ok((hash, bytes.len() as u64))
            })
            .await?;
        opened.recheck.as_ref()(deadline).await?;
        return Ok(ToolOutput::from(json!({
            "hash": hash, "ext": "glb", "kind": "model", "mime": "model/gltf-binary", "bytes": len
        })));
    }

    if has_supported_image_extension(&canon_file) {
        if file_bytes > MAX_FILE_BYTES as u64 {
            return Err(ServiceError::new(
                "file_too_large",
                "This image exceeds the maximum size limit.",
                false,
            )
            .into());
        }
        let proj = opened.project.clone();
        let st = state.clone();
        let loc_epoch = opened.grant.local_epoch;
        let leaf = PathBuf::from(canon_file.file_name().ok_or_else(host_errors::invalid)?);
        let media = state
            .blocking(deadline, Duration::from_secs(15), move || {
                let bytes = CheckedFile::open(&canon_parent, &leaf, MAX_FILE_BYTES, None)?
                    .read(MAX_FILE_BYTES)?;
                media_files::install(&proj, &bytes, || st.require_epoch(loc_epoch))
            })
            .await?;
        let mut reg_args = serde_json::to_value(&media).map_err(|_| host_errors::unavailable())?;
        reg_args["projectId"] = json!(opened.project.id);
        call_checked(
            state,
            &opened.project,
            "media.register",
            reg_args,
            deadline,
            |dl| opened.recheck.as_ref()(dl),
        )
        .await
        .map_err(Failure::Late)?;
        opened
            .project
            .media
            .lock()
            .map_err(|_| host_errors::unavailable())?
            .insert(media.hash.clone(), media.clone());
        return Ok(ToolOutput::from(json!({
            "hash": media.hash, "ext": media.ext, "kind": "image", "mime": media.mime,
            "bytes": media.bytes, "width": media.width, "height": media.height,
        })));
    }

    if !has_supported_audio_extension(&canon_file) && !has_supported_video_extension(&canon_file) {
        return Err(ServiceError::new(
            "invalid_arguments",
            "Unsupported media extension. Import .glb, .wav, .mp3, .m4a, .aac, .aiff, .png, .jpg, .webp, .mp4, or .mov.",
            false,
        )
        .into());
    }

    let (probe, meta) = probe::probe_av_stream(
        &state.app_data_dir,
        &canon_parent,
        &canon_file,
        file_bytes,
        deadline,
    )
    .await?;
    let (proj, st, loc_epoch, src_for_install, kind) = (
        opened.project.clone(),
        state.clone(),
        opened.grant.local_epoch,
        canon_file.clone(),
        probe.kind,
    );
    let media = state
        .blocking(deadline, Duration::from_secs(20), move || {
            media_stream::install_stream(&proj, &src_for_install, kind, meta, || {
                st.require_epoch(loc_epoch)
            })
        })
        .await?;

    let mut reg_args = serde_json::to_value(&media).map_err(|_| host_errors::unavailable())?;
    reg_args["projectId"] = json!(opened.project.id);
    call_checked(
        state,
        &opened.project,
        "media.register",
        reg_args,
        deadline,
        |dl| opened.recheck.as_ref()(dl),
    )
    .await
    .map_err(Failure::Late)?;
    opened
        .project
        .media
        .lock()
        .map_err(|_| host_errors::unavailable())?
        .insert(media.hash.clone(), media.clone());

    if probe.has_audio {
        let blob_path = opened
            .project
            .directory
            .join("media")
            .join(&media.hash[..2])
            .join(format!("{}.{}", media.hash, media.ext));
        let _ = probe::derive_peaks_sync(
            &state.app_data_dir,
            &opened.project.directory,
            &blob_path,
            &media.hash,
            deadline,
        )
        .await;
    }

    Ok(ToolOutput::from(json!({
        "hash": media.hash, "ext": media.ext, "kind": probe.kind.as_str(), "mime": media.mime,
        "bytes": media.bytes, "width": media.width, "height": media.height,
        "duration_ms": probe.duration_ms, "has_audio": probe.has_audio,
    })))
}
