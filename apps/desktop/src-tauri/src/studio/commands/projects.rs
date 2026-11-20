//! Native derives all locations; the host owns scene creation and interpretation.
mod edits;
mod effects;
mod open;

pub(crate) use edits::*;
pub(crate) use effects::*;
pub(crate) use open::*;

use std::sync::Arc;
use std::time::Duration;

use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use tauri::State;

use super::admission;
use crate::studio::{authority, file_io, files, host::errors, manifest, state::StudioState};

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_project_create(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    thread_id: String,
    title: String,
    draft: Option<bool>,
) -> Result<Value, ServiceError> {
    create_project(webview, state, thread_id, title, draft)
        .await
        .inspect_err(|error| {
            eprintln!(
                "[canvas-create] failed code={} retryable={}",
                error.code, error.retryable
            );
        })
}

async fn create_project(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    thread_id: String,
    title: String,
    draft: Option<bool>,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&webview, &state).await?;
    let grant = authority::authorize(&state, &thread_id, deadline).await?;
    let before_effect = |deadline| {
        let state = state.inner().clone();
        let expected = grant.clone();
        async move {
            let current = authority::authorize(&state, &expected.thread_id, deadline).await?;
            authority::same_grant(&expected, &current)
        }
    };
    let created = crate::studio::project_access::create_checked(
        &state,
        &grant,
        files::Root::from_draft_flag(draft),
        &title,
        deadline,
        before_effect,
    )
    .await?;
    let current = authority::authorize(&state, &thread_id, deadline).await?;
    authority::same_grant(&grant, &current)?;
    state.require_epoch(grant.local_epoch)?;
    serde_json::to_value(created).map_err(|_| errors::unavailable())
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_project_list(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    thread_id: String,
    draft: Option<bool>,
    allow_read_only: Option<bool>,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&webview, &state).await?;
    let authorize = || async {
        if allow_read_only == Some(true) {
            authority::authorize_readable_observed(
                &state,
                &thread_id,
                deadline,
                crate::studio::authority_observation::AuthorityClock::inert(),
            )
            .await
        } else {
            authority::authorize(&state, &thread_id, deadline).await
        }
    };
    let grant = authorize().await?;
    let checked = grant.clone();
    let root = files::Root::from_draft_flag(draft);
    let projects = state
        .blocking(deadline, Duration::from_secs(42), move || {
            list_in(&checked, root)
        })
        .await?;
    let latest = authorize().await?;
    authority::same_grant(&grant, &latest)?;
    state.require_epoch(grant.local_epoch)?;
    Ok(json!({"projects":projects}))
}

/// The saved canvases. Visible to the MCP discovery owner (`studio::mcp::discovery`) so it reuses this exact
/// bounded scan; agents never see drafts.
pub(crate) fn list(grant: &authority::Grant) -> Result<Vec<Value>, ServiceError> {
    list_in(grant, files::Root::Saved)
}

/// The canvases in one root: the worktree's saved ones, or the worktree's drafts.
pub(crate) fn list_in(
    grant: &authority::Grant,
    root_kind: files::Root,
) -> Result<Vec<Value>, ServiceError> {
    let expected = files::location(grant, root_kind)?;
    if expected
        .symlink_metadata()
        .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
    {
        return Ok(Vec::new());
    }
    let root = files::root(grant, root_kind, false)?;
    let mut entries = Vec::new();
    for entry in std::fs::read_dir(&root).map_err(|_| errors::unavailable())? {
        let entry = entry.map_err(|_| errors::unavailable())?;
        let name = entry
            .file_name()
            .into_string()
            .map_err(|_| errors::invalid())?;
        if files::slug(&name).is_err() {
            continue;
        }
        let metadata = entry
            .path()
            .symlink_metadata()
            .map_err(|_| errors::unavailable())?;
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            continue;
        }
        if entries.len() >= 1_000 {
            return Err(errors::too_large());
        }
        entries.push(name);
    }
    entries.sort();
    entries.into_iter().map(|slug| {
        let directory=file_io::directory(&root.join(&slug),false)?;
        match manifest::read(&directory) {
            Ok(manifest)=>Ok(json!({"projectId":manifest.id,"slug":slug,"title":manifest.title,
                "pages":manifest.pages.into_iter().map(|page|json!({"id":page.id,"name":page.name,"file":page.file})).collect::<Vec<_>>(),
                "updatedAt":manifest.created_at,"missing":false})),
            Err(_)=>{
                // Invalid metadata is a recoverable unavailable entry, never a path grant.
                file_io::directory(&directory,false)?;
                Ok(json!({"slug":slug,"title":slug,"pages":[],"updatedAt":null,"missing":true}))
            },
        }
    }).collect()
}

mod draft;
mod duplicate;
pub(crate) use draft::*;
pub(crate) use duplicate::*;
