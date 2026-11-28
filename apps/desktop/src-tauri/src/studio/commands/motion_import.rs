//! `studio_motion_import`: Host prepares a staged Editor project from a person-picked folder, and native publishes it.
#[path = "motion_import_errors.rs"]
mod errors_helper;
#[path = "motion_import_flow.rs"]
mod flow;
#[path = "motion_import_receipts.rs"]
mod receipts;
#[path = "motion_import_rendered.rs"]
mod rendered;
#[path = "motion_import_source.rs"]
mod source;
#[path = "motion_import_stage.rs"]
mod stage;

use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Arc, time::Duration};
use tauri::State;

use super::admission;
use crate::studio::{authority, deadline::Deadline, host::errors, state::StudioState};
use errors_helper::{sanitize, validate_request_id, validate_snapshot_hash};
use source::picked_source;
#[cfg(test)]
use stage::{candidates, make_stage, sweep_orphaned_stages, SettledStage};

const MAX_GUIDE_BYTES: usize = 256 * 1024;
const MAX_PLAN_BYTES: usize = 512 * 1024;
const COOPERATIVE_DEADLINE_MARGIN: Duration = Duration::from_secs(3);

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_motion_import_inspect(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    thread_id: String,
    source_folder: String,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&webview, &state).await?;
    let state = state.inner().clone();
    inspect_flow(&state, &thread_id, &source_folder, deadline)
        .await
        .inspect_err(|e| {
            tracing::warn!(
                target: "motion-import",
                code = %e.code,
                retryable = e.retryable,
                "motion import inspect failed"
            );
        })
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_motion_import(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    thread_id: String,
    source_folder: String,
    request_id: Option<String>,
    expected_snapshot_hash: Option<String>,
    rendered_clip: Option<String>,
) -> Result<Value, ServiceError> {
    let rendered_clip = rendered::validate_path(rendered_clip)?;
    let request_id = validate_request_id(request_id)?;
    let expected_snapshot_hash = validate_snapshot_hash(expected_snapshot_hash)?;
    if rendered_clip.is_some() && expected_snapshot_hash.is_some() {
        return Err(errors::invalid());
    }
    let (deadline, admission) = admission(&webview, &state).await?;
    let state = state.inner().clone();
    // Once accepted, the native operation owns its stage even if the editor closes mid-import.
    tauri::async_runtime::spawn(async move {
        let _admission = admission;
        flow::import_flow(
            &state,
            &thread_id,
            &source_folder,
            flow::ImportOpts {
                request_id: request_id.as_deref(),
                expected_snapshot_hash: expected_snapshot_hash.as_deref(),
                rendered_clip: rendered_clip.as_deref(),
                mcp_worktree_authorized: false,
            },
            deadline,
        )
        .await
        .inspect_err(|e| {
            tracing::warn!(
                target: "motion-import",
                code = %e.code,
                retryable = e.retryable,
                "motion import failed"
            );
        })
    })
    .await
    .map_err(|_| errors::unavailable())?
}

pub(in crate::studio) async fn import_flow_for_mcp(
    state: &Arc<StudioState>,
    thread_id: &str,
    source_folder: &str,
    deadline: Deadline,
) -> Result<Value, ServiceError> {
    flow::import_flow(
        state,
        thread_id,
        source_folder,
        flow::ImportOpts {
            request_id: None,
            expected_snapshot_hash: None,
            rendered_clip: None,
            mcp_worktree_authorized: true,
        },
        deadline,
    )
    .await
}

async fn inspect_flow(
    state: &Arc<StudioState>,
    thread_id: &str,
    source_folder: &str,
    deadline: Deadline,
) -> Result<Value, ServiceError> {
    let grant = authority::authorize(state, thread_id, deadline).await?;
    let _lease = state.host.lease();
    let requested = PathBuf::from(source_folder);
    let epoch = grant.local_epoch;
    let source = state
        .blocking(deadline, Duration::from_secs(42), move || {
            picked_source(&requested, Some(epoch))
        })
        .await?;
    recheck(state, &grant, deadline).await?;
    let connection = state.host.ensure(grant.local_epoch, deadline).await?;
    recheck(state, &grant, deadline).await?;

    let host_duration = deadline.remaining(Duration::from_secs(30))?;
    let mut inspect_args = json!({"sourceDirectory": source.path});
    if let Some(identity) = source.wire_identity() {
        inspect_args["importSourceIdentity"] = identity;
    }
    let rpc_id = state.host.next_request_id()?;
    let reply = connection
        .call(
            rpc_id,
            "editor.inspectMotionImport",
            inspect_args,
            host_duration,
        )
        .await
        .map_err(|err| sanitize(err, &[&source.path, &grant.worktree]))?;
    recheck(state, &grant, deadline).await?;

    match reply.get("kind").and_then(Value::as_str) {
        Some("plan") => {
            let mut plan = bounded_field(&reply, "plan", MAX_PLAN_BYTES, true)?;
            if errors_helper::rendered_fallback(&plan).is_none() {
                if let Some(fields) = plan.as_object_mut() {
                    fields.remove("renderedFallback");
                }
            }
            Ok(json!({"kind": "plan", "plan": plan}))
        }
        Some("guide") => Ok(
            json!({"kind": "guide", "guide": bounded_field(&reply, "guide", MAX_GUIDE_BYTES, false)?}),
        ),
        Some("error") => errors_helper::import_failure(&reply),
        _ => Err(errors::unavailable()),
    }
}

fn bounded_field(
    reply: &Value,
    key: &str,
    max_bytes: usize,
    require_object: bool,
) -> Result<Value, ServiceError> {
    let value = reply.get(key).cloned().ok_or_else(errors::unavailable)?;
    let size = serde_json::to_vec(&value).map_or(usize::MAX, |bytes| bytes.len());
    if value.is_null() || (require_object && !value.is_object()) || size > max_bytes {
        return Err(errors::unavailable());
    }
    Ok(value)
}

async fn recheck(
    state: &Arc<StudioState>,
    grant: &authority::Grant,
    deadline: Deadline,
) -> Result<(), ServiceError> {
    let current = authority::authorize(state, &grant.thread_id, deadline).await?;
    authority::same_grant(grant, &current)?;
    state.require_epoch(grant.local_epoch)
}

#[cfg(test)]
#[path = "motion_import_tests.rs"]
mod tests;
