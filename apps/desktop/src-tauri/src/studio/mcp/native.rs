//! `canvas_list` and `canvas_open` (list, open by id, create): native-owned, no host tool. Authority is the same
//! two daemon operations as every other call; nothing is trusted from a hint or a caller-supplied path.
use std::sync::Arc;

use exec_daemon::wire::WireToolContext;
use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::tool::{ToolOutcome, ToolOutput};
use serde_json::{json, Map, Value};
use tauri::Emitter;

use super::authority_call::{
    authorize, recheck as make_recheck, recheck_worktrees, Recheck, Target,
};
use super::open_args::{parse_open, OpenRequest};
use super::{discovery, errors, open_project::open_project, surface_guard};
use crate::studio::{
    authority, deadline::Deadline, files::Root, host::errors as host_errors, project_access,
    state::StudioState,
};

#[cfg(test)]
#[path = "native_finalize_tests.rs"]
mod finalize_tests;

pub(super) async fn run(
    state: &Arc<StudioState>,
    session: &str,
    context: &WireToolContext,
    tool: &str,
    args: Map<String, Value>,
    deadline: Deadline,
) -> ToolOutcome {
    let mut recheck: Option<Recheck> = None;
    let result = execute(state, session, context, tool, &args, deadline, &mut recheck).await;
    finalize(result, deadline, recheck).await
}

/// The failure-finalization path (extracted from `run`; REPAIRED after both genuine baseline REDs).
/// `recheck` is `Some` once authority was obtained.
pub(super) async fn finalize(
    result: Result<Value, ServiceError>,
    deadline: Deadline,
    recheck: Option<Recheck>,
) -> ToolOutcome {
    match (result, recheck) {
        (Ok(value), _) => Ok(ToolOutput::from(value)),
        // Authority was obtained: any failure rechecks before publication (contracts 12.1).
        (Err(error), Some(check)) => {
            Err(errors::publish(error.into(), deadline, |deadline| check(deadline)).await)
        }
        // Truly pre-authorization validation: fixed copy only.
        (Err(error), None) => Err(errors::tool(&error)),
    }
}

async fn execute(
    state: &Arc<StudioState>,
    session: &str,
    context: &WireToolContext,
    tool: &str,
    args: &Map<String, Value>,
    deadline: Deadline,
    slot: &mut Option<Recheck>,
) -> Result<Value, ServiceError> {
    let epoch = state.auth.transition_epoch();
    state
        .auth
        .ensure(0)
        .await
        .map_err(|_| ServiceError::new("signed_out", "Sign in to continue.", false))?;
    state.require_epoch(epoch)?;
    match tool {
        "canvas_list" => super::list::run(state, context, args, deadline, epoch, slot).await,
        "canvas_open" | "video_open" => {
            open(
                state,
                session,
                context,
                args,
                deadline,
                epoch,
                slot,
                tool == "video_open",
            )
            .await
        }
        _ => Err(host_errors::invalid()),
    }
}

/// `video_open` creates or resolves the project in the Editor's own storage.
#[allow(clippy::too_many_arguments)]
async fn open(
    state: &Arc<StudioState>,
    session: &str,
    context: &WireToolContext,
    args: &Map<String, Value>,
    deadline: Deadline,
    epoch: u64,
    slot: &mut Option<Recheck>,
    video: bool,
) -> Result<Value, ServiceError> {
    let request = parse_open(args, context.workspace_path.as_deref())?;
    let canvas = match &request {
        OpenRequest::Existing { canvas } => Some(canvas.clone()),
        OpenRequest::Create { .. } => None,
    };
    let (target, title, root) = match request {
        OpenRequest::Existing { canvas } => {
            let found = discovery::locate_fenced(
                slot,
                || recheck_worktrees(state, context.call_id.clone(), epoch),
                || discovery::locate(state, &context.call_id, &canvas, epoch, deadline),
            )
            .await?;
            (
                Target {
                    call_id: context.call_id.clone(),
                    canvas: Some(canvas.clone()),
                    worktree: Some(found.worktree),
                    run_id: None,
                    draft: found.root.is_draft(),
                },
                None,
                found.root,
            )
        }
        OpenRequest::Create {
            title,
            worktree,
            draft,
        } => (
            Target {
                call_id: context.call_id.clone(),
                canvas: None,
                worktree,
                run_id: None,
                draft,
            },
            Some(title),
            Root::from_draft_flag(Some(draft)),
        ),
    };
    let authority_result = authorize(state, &target, deadline, epoch).await?;
    let recheck = make_recheck(state, target, epoch);
    *slot = Some(recheck.clone()); // authority obtained
    let grant = authority::authorize(state, &authority_result.thread_id, deadline).await?;
    if grant.worktree != authority_result.worktree
        || grant.account_epoch != authority_result.account_epoch
    {
        return Err(host_errors::unavailable());
    }
    let (canvas, slug, storage_root) = match title {
        Some(title) => {
            let create_root = if video { root.editor() } else { root };
            let before_effect = |deadline: Deadline| {
                let (state, recheck, expected) = (state.clone(), recheck.clone(), grant.clone());
                async move {
                    recheck(deadline).await?;
                    let current =
                        authority::authorize(&state, &expected.thread_id, deadline).await?;
                    authority::same_grant(&expected, &current)
                }
            };
            let created = project_access::create_checked(
                state,
                &grant,
                create_root,
                &title,
                deadline,
                before_effect,
            )
            .await?;
            (created.project_id, created.slug, create_root)
        }
        None => {
            let canvas = canvas.ok_or_else(host_errors::invalid)?;
            let row = discovery::entry(state, &grant, &canvas, root, deadline).await?;
            let slug = row
                .get("slug")
                .and_then(Value::as_str)
                .ok_or_else(host_errors::unavailable)?
                .to_owned();
            let is_video = surface_guard::entry_is_video(root, &row);
            let target_root = surface_guard::enforce_surface_and_target_root(
                state, &canvas, &grant, root, is_video, video,
            )?;
            (canvas, slug, target_root)
        }
    };
    let (project, _lease) = open_project(
        state,
        session,
        &grant,
        (&canvas, &slug, storage_root),
        &recheck,
        deadline,
    )
    .await?;
    let root = project.root;
    let row = discovery::entry(state, &grant, &canvas, root, deadline).await?;
    recheck(deadline).await?; // authority still live before publication
    let mut event =
        json!({"projectId": canvas, "slug": slug, "threadId": authority_result.thread_id});
    if video {
        event["surface"] = json!("editor");
    }
    let mut result = json!({
        "canvas": canvas, "title": row["title"], "folder": discovery::folder(&row, root),
        "worktree": grant.worktree.to_string_lossy(), "pages": discovery::pages(&row),
    });
    if root.is_draft() {
        event["draft"] = json!(true);
        result["draft"] = json!(true);
    }
    let _ = state.app.emit_to("console", "studio://agent-opened", event);
    Ok(result)
}
