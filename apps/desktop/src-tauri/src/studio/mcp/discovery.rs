//! Bounded, manifest-only canvas discovery for MCP (contracts 12.4). It reuses the Console's exact scan
//! (`commands::projects::list`, symlink-refusing, 1,000 folders per worktree) and adds only the aggregate
//! 200-canvas cap and the owner narrowing. It never reads scene nodes and grants no path by itself:
//! every effect re-runs `authorize_studio_mcp` with the discovered worktree.
use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use exec_domain::reliability::ServiceError;
use serde_json::Value;

use super::authority_call::{worktrees, Listed, Recheck};
use crate::studio::{
    authority, commands::list, deadline::Deadline, files, host::errors, state::StudioState,
};

pub(super) const MAX_CANVASES: usize = 200;

pub(super) struct Found {
    pub(super) thread_id: String,
    pub(super) worktree: String,
    /// The scan row: `{projectId,slug,title,pages:[{id,name,file}],updatedAt,missing}`.
    pub(super) entry: Value,
}

/// Scans the given owned worktrees. `only` keeps rows whose manifest id equals it (Canvas principals).
pub(super) async fn scan(
    state: &Arc<StudioState>,
    owned: &[Listed],
    only: Option<&str>,
    deadline: Deadline,
) -> Result<Vec<Found>, ServiceError> {
    let mut found = Vec::new();
    for item in owned {
        let grant = authority::authorize(state, &item.thread_id, deadline).await?;
        if grant.worktree.to_string_lossy() != item.worktree_path {
            continue; // the daemon's canonical path and the person grant must agree, else skip
        }
        let checked = grant.clone();
        let rows = state
            .blocking(deadline, Duration::from_secs(42), move || list(&checked))
            .await?;
        for entry in rows {
            let usable = entry.get("missing") == Some(&Value::Bool(false))
                && entry.get("projectId").and_then(Value::as_str).is_some();
            let wanted =
                only.is_none_or(|id| entry.get("projectId").and_then(Value::as_str) == Some(id));
            if !usable || !wanted {
                continue;
            }
            if found.len() >= MAX_CANVASES {
                return Err(errors::too_large());
            }
            found.push(Found {
                thread_id: item.thread_id.clone(),
                worktree: item.worktree_path.clone(),
                entry,
            });
        }
        state.require_epoch(grant.local_epoch)?;
    }
    Ok(found)
}

/// The worktree holding `canvas`. An already open project answers without a disk scan; the answer is still
/// only a candidate until `authorize_studio_mcp` accepts it.
pub(super) async fn locate(
    state: &Arc<StudioState>,
    call_id: &str,
    canvas: &str,
    epoch: u64,
    deadline: Deadline,
) -> Result<Found, ServiceError> {
    if let Ok(project) = state.project(canvas, None) {
        return Ok(Found {
            thread_id: project.grant.thread_id.clone(),
            worktree: project.grant.worktree.to_string_lossy().into_owned(),
            entry: serde_json::json!({"projectId": project.id, "slug": project.slug}),
        });
    }
    let owned = worktrees(state, call_id, deadline, epoch).await?;
    scan(state, &owned, Some(canvas), deadline)
        .await?
        .into_iter()
        .next()
        .ok_or_else(|| ServiceError::new("not_found", "That canvas was not found.", false))
}

/// Caller fence around `locate`. `locate` obtains daemon worktree authority (`authorize_studio_worktrees`) and then scans
/// manifests, so a not-found/filesystem failure AFTER that authorized work must not look like pre-authority validation.
/// REPAIRED after the genuine baseline RED (2 assertion failures: slot None, listing calls 0 vs 1): the slot is installed
/// before `locate` runs. Owning regression: `discovery_fence_tests`.
pub(super) async fn locate_fenced<L, Fut>(
    slot: &mut Option<Recheck>,
    listing: impl FnOnce() -> Recheck,
    locate: L,
) -> Result<Found, ServiceError>
where
    L: FnOnce() -> Fut,
    Fut: Future<Output = Result<Found, ServiceError>>,
{
    // `locate`'s first step is the daemon listing authority; install its recheck before any discovery error can exist.
    *slot = Some(listing());
    locate().await
}

/// The scan row of one canvas inside an already person-authorized worktree (bounded, manifest-only).
pub(super) async fn entry(
    state: &Arc<StudioState>,
    grant: &authority::Grant,
    canvas: &str,
    deadline: Deadline,
) -> Result<Value, ServiceError> {
    let checked = grant.clone();
    let rows = state
        .blocking(deadline, Duration::from_secs(42), move || list(&checked))
        .await?;
    rows.into_iter()
        .find(|row| row.get("projectId").and_then(Value::as_str) == Some(canvas))
        .ok_or_else(|| ServiceError::new("not_found", "That canvas was not found.", false))
}

/// Public `canvas_list`/`canvas_open` page summary: engine ids and names only (no file names).
/// The canvas's folder inside its worktree, such as `canvases/landing-page`. Discovery scans the saved
/// folder only, so this is where an agent finds the canvas's media; it joins it with `worktree`.
pub(super) fn folder(entry: &Value) -> Value {
    entry
        .get("slug")
        .and_then(Value::as_str)
        .map_or(Value::Null, |slug| {
            Value::String(files::dir_label(files::Root::Saved, slug))
        })
}

pub(super) fn pages(entry: &Value) -> Value {
    Value::Array(
        entry
            .get("pages")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(|page| serde_json::json!({"id": page.get("id"), "name": page.get("name")}))
            .collect(),
    )
}

#[cfg(test)]
#[path = "discovery_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "discovery_fence_tests.rs"]
mod fence_tests;
