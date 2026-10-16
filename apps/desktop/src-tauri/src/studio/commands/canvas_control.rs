//! `canvas_harness_session_{send,respond,close}` (contracts 12.4.2).
//!
//! send and respond are live effects: admission, current authority (G2), the run found by
//! `Ready(session_id)`, then the private operation with the binding's `run_id` and CAPTURED epoch.
//! close is cleanup: admission and G3 only (no authority call, no `require_epoch`), so a revoked grant,
//! an ended run or a changed account never strands an owner. A signed-out user stays retained and fenced.

use std::sync::Arc;
use std::time::Duration;

use crate::ui_webview::CallerWebview;
use exec_domain::harness_host::runtime::operations::canvas::{
    StudioCanvasHarnessClose, StudioCanvasHarnessRespond, StudioCanvasHarnessSend,
};
use exec_domain::reliability::ServiceError;
use serde_json::Value;
use tauri::State;

use super::admission;
use super::canvas_reserve::{
    assign_session, find_session, recheck_binding, Recheck, SessionExpect,
};
use crate::studio::{
    authority,
    deadline::Deadline,
    host::errors,
    state::{Project, RunBinding, SessionSlot, StudioState},
};

const STREAM_CALL_MAX: Duration = Duration::from_secs(46);

fn unavailable() -> ServiceError {
    ServiceError::new("not_found", "This canvas run is unavailable.", false)
}

/// G2 for a live effect: the same Arc, `require_epoch`, G1, `running`, and `Ready(session_id)`.
async fn live_binding(
    state: &Arc<StudioState>,
    thread_id: &str,
    project_id: &str,
    session_id: &str,
    deadline: Deadline,
) -> Result<(Arc<Project>, String, RunBinding), ServiceError> {
    let (project, _) = authority::project(state, project_id, None, deadline).await?;
    if project.grant.thread_id != thread_id {
        return Err(errors::invalid());
    }
    let wanted = |slot: &SessionSlot| matches!(slot, SessionSlot::Ready(id) if id == session_id);
    let (run_id, _) = find_session(&project, wanted).ok_or_else(unavailable)?;
    let require = |epoch: u64| state.require_epoch(epoch);
    let binding = recheck_binding(
        &project,
        &project,
        &require,
        &run_id,
        &SessionExpect::Ready(session_id.to_owned()),
        Recheck::Live,
    )?;
    Ok((project, run_id, binding))
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn canvas_harness_session_send(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    thread_id: String,
    project_id: String,
    session_id: String,
    text: String,
    effort: Option<String>,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&webview, &state).await?;
    let (_, run_id, binding) =
        live_binding(&state, &thread_id, &project_id, &session_id, deadline).await?;
    let args = StudioCanvasHarnessSend {
        thread_id,
        project_id,
        run_id,
        account_epoch: binding.account_epoch,
        session_id,
        text,
        effort,
    };
    let supervisor = state.daemon.clone();
    state
        .blocking(deadline, STREAM_CALL_MAX, move || {
            supervisor.studio_canvas_harness_send(&args)
        })
        .await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn canvas_harness_session_respond(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    thread_id: String,
    project_id: String,
    session_id: String,
    native_request_id: String,
    response: Value,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&webview, &state).await?;
    let (_, run_id, binding) =
        live_binding(&state, &thread_id, &project_id, &session_id, deadline).await?;
    let args = StudioCanvasHarnessRespond {
        thread_id,
        project_id,
        run_id,
        account_epoch: binding.account_epoch,
        session_id,
        native_request_id,
        response,
    };
    let supervisor = state.daemon.clone();
    state
        .blocking(deadline, STREAM_CALL_MAX, move || {
            supervisor.studio_canvas_harness_respond(&args)
        })
        .await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn canvas_harness_session_close(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    thread_id: String,
    project_id: String,
    session_id: String,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&webview, &state).await?;
    // G3: the retained project straight from the owner map. No `state.project(..)` (it calls
    // `require_epoch`) and no authority call.
    let project = state
        .projects
        .lock()
        .map_err(|_| errors::unavailable())?
        .get(&project_id)
        .cloned()
        .ok_or_else(unavailable)?;
    if project.grant.thread_id != thread_id {
        return Err(errors::invalid());
    }
    let wanted = |slot: &SessionSlot| matches!(slot, SessionSlot::Ready(id) | SessionSlot::Closing(id) if id == &session_id);
    let (run_id, binding) = find_session(&project, wanted).ok_or_else(unavailable)?;
    let never = |_: u64| Ok(());
    // `Ready -> Closing(id)` BEFORE the call, so no new send can be admitted; `Closing` is a no-op.
    if matches!(binding.session, SessionSlot::Ready(_)) {
        assign_session(
            &project,
            &project,
            &never,
            &run_id,
            &SessionExpect::Ready(session_id.clone()),
            Recheck::Retained,
            SessionSlot::Closing(session_id.clone()),
        )?;
    }
    let args = StudioCanvasHarnessClose {
        thread_id,
        project_id,
        run_id: run_id.clone(),
        account_epoch: binding.account_epoch,
        session_id: session_id.clone(),
    };
    let supervisor = state.daemon.clone();
    let closed = state
        .blocking(deadline, STREAM_CALL_MAX, move || {
            supervisor.studio_canvas_harness_close(&args)
        })
        .await?;
    // `Closed` only on the daemon's acknowledged result; any failure above leaves `Closing` fenced.
    let _ = assign_session(
        &project,
        &project,
        &never,
        &run_id,
        &SessionExpect::Closing(session_id),
        Recheck::Retained,
        SessionSlot::Closed,
    );
    Ok(closed)
}
