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
    editor: Option<bool>,
) -> Result<Value, ServiceError> {
    create_project(webview, state, thread_id, title, draft, editor)
        .await
        .inspect_err(|error| {
            tracing::warn!(
                target: "canvas-create",
                code = %error.code,
                retryable = error.retryable,
                "canvas project creation failed"
            );
        })
}

async fn create_project(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    thread_id: String,
    title: String,
    draft: Option<bool>,
    editor: Option<bool>,
) -> Result<Value, ServiceError> {
    let root = files::Root::from_draft_flag(draft);
    let root = if editor == Some(true) {
        root.editor()
    } else {
        root
    };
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
        root,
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
            Ok(list_pair(&checked, root)?
                .into_iter()
                .map(|(_, row)| row)
                .collect::<Vec<_>>())
        })
        .await?;
    let latest = authorize().await?;
    authority::same_grant(&grant, &latest)?;
    state.require_epoch(grant.local_epoch)?;
    Ok(json!({"projects":projects}))
}

/// One bounded inventory for both surfaces at a given visibility (saved or private draft).
pub(crate) fn list_pair(
    grant: &authority::Grant,
    root: files::Root,
) -> Result<Vec<(files::Root, Value)>, ServiceError> {
    let mut rows = Vec::new();
    for root in [root.canvas(), root.editor()] {
        let entries = list_in(grant, root)?;
        if rows.len() + entries.len() > 1_000 {
            return Err(errors::too_large());
        }
        rows.extend(entries.into_iter().map(|row| (root, row)));
    }
    Ok(rows)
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
            Ok(manifest)=>{
                let mut entry=json!({"projectId":manifest.id,"slug":slug,"title":manifest.title,
                    "pages":manifest.pages.iter().map(|page|json!({"id":page.id,"name":page.name,"file":page.file})).collect::<Vec<_>>(),
                    "updatedAt":manifest.created_at,"missing":false});
                if root_kind.is_editor() || files::has_video_timeline(&manifest) {
                    entry["surface"]=json!("editor");
                }
                Ok(entry)
            },
            Err(_)=>{
                // Invalid metadata is a recoverable unavailable entry, never a path grant.
                file_io::directory(&directory,false)?;
                let mut entry=json!({"slug":slug,"title":slug,"pages":[],"updatedAt":null,"missing":true});
                if root_kind.is_editor() {
                    entry["surface"]=json!("editor");
                }
                Ok(entry)
            },
        }
    }).collect()
}
#[cfg(test)]
mod surface_tests {
    use super::*;

    fn manifest(timeline: Value) -> manifest::Manifest {
        let mut value = json!({"schema":1,"id":"cp_x","title":"T","createdAt":"2026-01-01T00:00:00Z",
            "engine":"exec-studio@1","root":"0:0","pages":[],"media":[]});
        if !timeline.is_null() {
            value["timeline"] = timeline;
        }
        serde_json::from_value(value).expect("manifest")
    }

    #[test]
    fn a_project_with_a_timeline_reopens_as_a_video_and_any_other_as_a_canvas() {
        assert!(files::has_video_timeline(&manifest(
            json!({"tracks":[],"clips":[]})
        )));
        assert!(!files::has_video_timeline(&manifest(Value::Null)));
        assert!(!files::has_video_timeline(&manifest(json!("junk"))));
    }
}

mod draft;
mod duplicate;
pub(crate) use draft::*;
pub(crate) use duplicate::*;
