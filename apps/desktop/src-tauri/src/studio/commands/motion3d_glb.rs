//! `.glb` and derived audio-peaks asset resolution, content-addressed `.glb` staging, and dialog import.
use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};

use exec_domain::reliability::ServiceError;
use ring::digest::{digest, SHA1_FOR_LEGACY_USE_ONLY};
use serde_json::{json, Value};
use tauri_plugin_dialog::DialogExt;

use super::super::admission_with_deadline;
use super::{Motion3dProjectArgs, CMD_DEADLINE};
use crate::studio::{
    authority,
    checked_file::{CheckedFile, Identity},
    deadline::Deadline,
    file_io,
    host::errors,
    import_diagnostics, manifest,
    media_registry::{is_icloud_placeholder, MAX_PATH_BYTES},
    media_scheme::motion3d::{read_verified_glb, verify_glb_bytes, MAX_GLB_BLOB_BYTES},
    no_replace,
    state::StudioState,
    validation,
};
use crate::ui_webview::CallerWebview;

const MAX_PEAKS_BYTES: usize = 8 * 1024 * 1024;

pub(in crate::studio) fn resolve_motion3d_asset_path(
    dir: &Path,
    hash: &str,
    ext: &str,
) -> Result<Option<PathBuf>, ServiceError> {
    let not_found = || ServiceError::new("not_found", "That media item was not found.", false);
    if ext.eq_ignore_ascii_case("glb") {
        let rel = manifest::sha1_hex(hash)
            .then(|| format!("media/{}/{hash}.glb", &hash[..2]))
            .ok_or_else(errors::invalid)?;
        if dir
            .join(&rel)
            .symlink_metadata()
            .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
        {
            return Err(not_found());
        }
        return read_verified_glb(dir, Path::new(&rel), hash).map(|_| Some(dir.join(rel)));
    }
    if ext.eq_ignore_ascii_case("peaks-v1.bin") || ext.eq_ignore_ascii_case("peaks-v1") {
        let rel = manifest::sha1_hex(hash)
            .then(|| format!("media/derived/{hash}/peaks-v1.bin"))
            .ok_or_else(errors::invalid)?;
        if dir
            .join(&rel)
            .symlink_metadata()
            .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
        {
            return Err(not_found());
        }
        let (_, path, meta) = file_io::open_read(dir, Path::new(&rel), MAX_PEAKS_BYTES)?;
        return (meta.len() > 0)
            .then_some(Some(path))
            .ok_or_else(errors::invalid);
    }
    Ok(None)
}

pub(in crate::studio) fn install_glb_blob_for_mcp(
    project_dir: &Path,
    bytes: &[u8],
) -> Result<String, ServiceError> {
    install_glb_blob(project_dir, bytes)
}

pub(super) fn install_glb_blob(project_dir: &Path, bytes: &[u8]) -> Result<String, ServiceError> {
    verify_glb_bytes(bytes)?;
    let hash: String = digest(&SHA1_FOR_LEGACY_USE_ONLY, bytes)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let shard = file_io::directory(&project_dir.join("media").join(&hash[..2]), true)?;
    let (name, tmp) = (
        format!("{hash}.glb"),
        format!(".studio-glb-{}", uuid::Uuid::new_v4()),
    );
    let (dest, tmp_path) = (shard.join(&name), shard.join(&tmp));
    if dest.symlink_metadata().is_ok() {
        return (file_io::read(&shard, Path::new(&name), MAX_GLB_BLOB_BYTES)? == bytes)
            .then_some(hash)
            .ok_or_else(errors::invalid);
    }
    file_io::write_exclusive(&shard, Path::new(&tmp), bytes)?;
    match no_replace::publish(&tmp_path, &dest) {
        Ok(()) => {
            exec_domain::fs::sync_parent_directory(&shard);
            Ok(hash)
        }
        Err(err) if err.code == "name_taken" => {
            let _ = std::fs::remove_file(&tmp_path);
            (file_io::read(&shard, Path::new(&name), MAX_GLB_BLOB_BYTES)? == bytes)
                .then_some(hash)
                .ok_or_else(errors::invalid)
        }
        Err(err) => {
            let _ = std::fs::remove_file(&tmp_path);
            Err(err)
        }
    }
}

fn read_picked_glb(picked: &Path) -> Result<(Vec<u8>, String), ServiceError> {
    let bad = || {
        ServiceError::new(
            "unreadable_file",
            "This 3D model file could not be read.",
            false,
        )
    };
    if !picked.is_absolute()
        || picked.to_str().is_none_or(|s| s.len() > MAX_PATH_BYTES)
        || !picked
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("glb"))
        || is_icloud_placeholder(picked)
    {
        return Err(bad());
    }
    let meta = picked.symlink_metadata().map_err(|_| bad())?;
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() < 12 {
        return Err(bad());
    }
    if meta.len() > MAX_GLB_BLOB_BYTES as u64 {
        return Err(ServiceError::new(
            "file_too_large",
            "This 3D model exceeds the 32 MB limit.",
            false,
        ));
    }
    let (expected, parent, leaf) = (
        Identity::of(&meta).map_err(|_| bad())?,
        picked
            .parent()
            .ok_or_else(bad)?
            .canonicalize()
            .map_err(|_| bad())?,
        picked.file_name().ok_or_else(bad)?,
    );
    let leaf_meta = parent.join(leaf).symlink_metadata().map_err(|_| bad())?;
    if !leaf_meta.is_file()
        || leaf_meta.file_type().is_symlink()
        || Identity::of(&leaf_meta).ok() != Some(expected)
    {
        return Err(bad());
    }
    let bytes = CheckedFile::open(&parent, Path::new(leaf), MAX_GLB_BLOB_BYTES, None)
        .map_err(|_| bad())?
        .read(MAX_GLB_BLOB_BYTES)?;
    verify_glb_bytes(&bytes).map_err(|_| {
        ServiceError::new(
            "invalid_arguments",
            "Invalid glTF 2.0 binary header.",
            false,
        )
    })?;
    let raw = import_diagnostics::sanitize_file_name(picked).unwrap_or_else(|| "Model".to_owned());
    let stem = raw
        .strip_suffix(".glb")
        .or_else(|| raw.strip_suffix(".GLB"))
        .unwrap_or(&raw)
        .to_owned();
    Ok((
        bytes,
        if stem.is_empty() {
            "Model".to_owned()
        } else {
            stem
        },
    ))
}

pub(super) async fn import_glb_flow(
    webview: &CallerWebview,
    state: &Arc<StudioState>,
    args: Motion3dProjectArgs,
) -> Result<Value, ServiceError> {
    if !manifest::project_id(&args.project_id)
        || args
            .client_id
            .as_deref()
            .is_some_and(|c| validation::id(c).is_err())
    {
        return Err(errors::invalid());
    }
    let (deadline, admission) = admission_with_deadline(webview, state, CMD_DEADLINE).await?;
    let (project, grant) =
        authority::project(state, &args.project_id, args.client_id.as_deref(), deadline).await?;
    if !project.root.is_editor() || grant.read_only {
        return Err(errors::invalid());
    }
    drop(admission);
    let (tx, rx) = tokio::sync::oneshot::channel();
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        state
            .app
            .dialog()
            .file()
            .set_title("Import 3D model")
            .add_filter("glTF binary", &["glb"])
            .pick_file(move |p| {
                let _ = tx.send(
                    p.map(|fp| fp.into_path().map_err(|_| errors::invalid()))
                        .transpose(),
                );
            });
    }));
    let Some(picked) = tokio::time::timeout(Duration::from_secs(600), rx)
        .await
        .map_err(|_| errors::timeout())?
        .map_err(|_| errors::unavailable())??
    else {
        return Ok(json!({ "canceled": true }));
    };
    let post_deadline = Deadline(Instant::now() + CMD_DEADLINE);
    let (_, _post_adm) = admission_with_deadline(webview, state, CMD_DEADLINE).await?;
    let (current, latest) = authority::project(
        state,
        &args.project_id,
        args.client_id.as_deref(),
        post_deadline,
    )
    .await?;
    authority::same_grant(&grant, &latest)?;
    if !Arc::ptr_eq(&project, &current) || latest.read_only {
        return Err(errors::unavailable());
    }
    state.require_epoch(latest.local_epoch)?;
    let dir = current.directory.clone();
    let (hash, bytes_len, label) = state
        .blocking(post_deadline, Duration::from_secs(20), move || {
            let (bytes, label) = read_picked_glb(&picked)?;
            Ok((install_glb_blob(&dir, &bytes)?, bytes.len(), label))
        })
        .await?;
    Ok(json!({ "canceled": false, "hash": hash, "ext": "glb", "bytes": bytes_len, "label": label }))
}
