//! Project-scoped Editor media, timeline clip, and scene-graph node media hash resolution.
use std::path::{Path, PathBuf};
use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde_json::{json, Map, Value};

use super::super::host_call::{Failure, Opened};
use super::super::route::HOST_ID_MAX;
use super::args::{extract_node_media_hash, map_get_node_failure, parse_hash_token};
use crate::studio::{
    commands::{call_checked, resolve_motion3d_asset_path},
    deadline::Deadline,
    host::errors as host_errors,
    state::StudioState,
    video::job::cancel::CancelToken,
};
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::studio::mcp) enum SelectorKind {
    Node,
    Hash,
    Media,
    Clip,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(in crate::studio::mcp) struct MediaSelector {
    pub(in crate::studio::mcp) kind: SelectorKind,
    pub(in crate::studio::mcp) value: String,
}

pub(in crate::studio::mcp) struct CancelOnDrop(pub(in crate::studio::mcp) CancelToken);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.cancel();
    }
}

#[cfg(unix)]
fn create_private_dir(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
    std::fs::DirBuilder::new().mode(0o700).create(path)?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))
}

#[cfg(not(unix))]
fn create_private_dir(path: &Path) -> std::io::Result<()> {
    std::fs::create_dir(path)
}

pub(in crate::studio::mcp) struct TempOutDir(std::path::PathBuf);

impl TempOutDir {
    pub(in crate::studio::mcp) fn create(app_data_dir: &Path) -> Result<Self, ServiceError> {
        let parent = app_data_dir.join("video-tmp");
        std::fs::create_dir_all(&parent).map_err(|_| host_errors::unavailable())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&parent, std::fs::Permissions::from_mode(0o700));
        }
        let out_dir = parent.join(format!("frame-out-{}", uuid::Uuid::new_v4()));
        create_private_dir(&out_dir).map_err(|_| host_errors::unavailable())?;
        Ok(Self(out_dir))
    }

    pub(in crate::studio::mcp) fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempOutDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn opt_selector_str(args: &Map<String, Value>, key: &str) -> Result<Option<String>, ServiceError> {
    match args.get(key) {
        None => Ok(None),
        Some(Value::String(v)) if !v.is_empty() && v.len() <= HOST_ID_MAX => Ok(Some(v.clone())),
        Some(_) => Err(host_errors::invalid()),
    }
}

pub(in crate::studio::mcp) fn parse_media_selector(
    args: &Map<String, Value>,
) -> Result<MediaSelector, ServiceError> {
    let candidates = [
        (SelectorKind::Node, opt_selector_str(args, "node")?),
        (SelectorKind::Hash, opt_selector_str(args, "hash")?),
        (SelectorKind::Media, opt_selector_str(args, "media")?),
        (SelectorKind::Clip, opt_selector_str(args, "clip")?),
    ];
    let mut found: Option<MediaSelector> = None;
    for (kind, maybe_val) in candidates {
        if let Some(value) = maybe_val {
            if found.is_some() {
                return Err(host_errors::invalid());
            }
            found = Some(MediaSelector { kind, value });
        }
    }
    found.ok_or_else(host_errors::invalid)
}

pub(in crate::studio::mcp) fn extract_timeline_clip_hash(
    timeline_read: &Value,
    clip_id: &str,
) -> Option<String> {
    let clips = timeline_read.get("clips")?.as_array()?;
    let clip = clips
        .iter()
        .find(|c| c.get("id").and_then(Value::as_str) == Some(clip_id))?;
    clip.get("src")
        .and_then(|s| s.get("hash"))
        .and_then(Value::as_str)
        .and_then(parse_hash_token)
        .map(str::to_owned)
}

async fn lookup_clip_hash(
    state: &Arc<StudioState>,
    opened: &Opened,
    clip_id: &str,
    deadline: Deadline,
) -> Result<Option<String>, Failure> {
    let reply = call_checked(
        state,
        &opened.project,
        "timeline.read",
        json!({
            "projectId": opened.project.id,
            "include": ["clips"],
        }),
        deadline,
        |d| (opened.recheck)(d),
    )
    .await
    .map_err(Failure::Late)?;
    Ok(extract_timeline_clip_hash(&reply, clip_id))
}

pub(in crate::studio::mcp) async fn fetch_canvas_node(
    state: &Arc<StudioState>,
    opened: &Opened,
    node_id: &str,
    deadline: Deadline,
) -> Result<Value, Failure> {
    let envelope = json!({
        "projectId": opened.project.id,
        "tool": "get_node",
        "args": { "id": node_id, "depth": 0 },
        "actor": opened.authority.actor,
        "expect": "read",
    });
    call_checked(
        state,
        &opened.project,
        "tool.call",
        envelope,
        deadline,
        |d| (opened.recheck)(d),
    )
    .await
    .map_err(map_get_node_failure)
}

pub(in crate::studio::mcp) async fn resolve_media_selector_hash(
    state: &Arc<StudioState>,
    opened: &Opened,
    selector: &MediaSelector,
    deadline: Deadline,
) -> Result<String, Failure> {
    if let Some(hash) = parse_hash_token(&selector.value) {
        let in_project = opened
            .project
            .media
            .lock()
            .map_err(|_| host_errors::unavailable())?
            .contains_key(hash);
        if in_project {
            return Ok(hash.to_owned());
        }
        if selector.kind == SelectorKind::Hash {
            return Err(
                ServiceError::new("not_found", "That media item was not found.", false).into(),
            );
        }
    } else if selector.kind == SelectorKind::Hash {
        return Err(host_errors::invalid().into());
    }

    if selector.kind == SelectorKind::Clip {
        return lookup_clip_hash(state, opened, &selector.value, deadline)
            .await?
            .ok_or_else(|| {
                ServiceError::new("not_found", "That media item was not found.", false).into()
            });
    }

    if let Some(clip_hash) = lookup_clip_hash(state, opened, &selector.value, deadline).await? {
        return Ok(clip_hash);
    }

    let described = fetch_canvas_node(state, opened, &selector.value, deadline).await?;
    extract_node_media_hash(&described, &selector.value).ok_or_else(|| {
        ServiceError::new("not_found", "That media item was not found.", false).into()
    })
}

pub(in crate::studio) fn resolve_auxiliary_capture_asset_path(
    project_directory: &Path,
    hash: &str,
    ext: &str,
) -> Result<Option<PathBuf>, ServiceError> {
    resolve_motion3d_asset_path(project_directory, hash, ext)
}

pub(in crate::studio::mcp) async fn resolve_project_asset(
    state: &Arc<StudioState>,
    opened: &Opened,
    hash: &str,
    ext: &str,
    deadline: Deadline,
) -> Result<PathBuf, Failure> {
    if matches!(
        ext.to_ascii_lowercase().as_str(),
        "woff2" | "glb" | "peaks-v1.bin" | "peaks-v1"
    ) {
        let (reg, proj, h, e) = (
            state.media.clone(),
            opened.project.clone(),
            hash.to_owned(),
            ext.to_owned(),
        );
        return Ok(state
            .blocking(deadline, std::time::Duration::from_secs(5), move || {
                reg.resolve_media_path(&proj, &h, &e)
            })
            .await?);
    }
    Ok(super::resolve_project_media(state, opened, hash, deadline)
        .await?
        .1)
}
