//! `canvas_harness_session_create`: native reserves, mints and begins the run BEFORE the private create
//! (contracts 4.3 and 12.4.2). The public result is `{ready, runId}`.
//!
//! Order: admission, current authority (G2a), eligibility, reserve, begin, `None -> Starting`, private
//! create, then authority again and `Starting -> Ready(id)`. Outcomes: a definitive pre-effect refusal
//! ends the run with the session back at `None`; a success the recheck refuses is closed with the
//! binding's CAPTURED epoch and stays `Closing(id)` until closure is acknowledged; anything uncertain
//! (timeout, lost transport, cancelled) is `Uncertain` and stays occupied until a cleanup event or a
//! manual close resolves it.

use std::sync::Arc;
use std::time::Duration;

use crate::ui_webview::CallerWebview;
use exec_domain::harness_host::runtime::canvas_harness_verified;
use exec_domain::harness_host::runtime::operations::canvas::{
    StudioCanvasHarnessClose, StudioCanvasHarnessCreate,
};
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use tauri::State;

use super::admission;
use super::canvas_reserve::{
    assign_session, definitive_refusal, discard_unbegun, recheck_binding, reserve_run, Recheck,
    Reserved, SessionExpect,
};
use super::runs::{begin_run, end_run};
use crate::studio::{
    authority,
    deadline::Deadline,
    host::errors,
    state::{SessionSlot, StudioState},
};

const MAX_CREATE_MS: u128 = 42_000;

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn canvas_harness_session_create(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    thread_id: String,
    project_id: String,
    harness_id: String,
    model_id: Option<String>,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&webview, &state).await?;
    create_flow(
        &state, thread_id, project_id, harness_id, model_id, deadline,
    )
    .await
}

fn refused_agent() -> ServiceError {
    ServiceError::new(
        "unsupported_capability",
        "Canvas is not available for this agent yet. Choose another agent.",
        false,
    )
}

/// Best effort: a fresh bounded deadline, because the create may have consumed the command's own.
async fn end_failed(state: &Arc<StudioState>, reserved: &Reserved) {
    let _ = end_run(state, reserved, "failed", Deadline::command()).await;
}

async fn create_flow(
    state: &Arc<StudioState>,
    thread_id: String,
    project_id: String,
    harness_id: String,
    model_id: Option<String>,
    deadline: Deadline,
) -> Result<Value, ServiceError> {
    if !canvas_harness_verified(&harness_id) {
        return Err(refused_agent());
    }
    let (project, _) = authority::project(state, &project_id, None, deadline).await?; // G2a
    if project.grant.thread_id != thread_id {
        return Err(errors::invalid());
    }
    let reserved = reserve_run(&project)?;
    let run_id = reserved.run_id.clone();
    if let Err(error) = begin_run(state, &reserved, deadline).await {
        discard_unbegun(&project, &run_id);
        return Err(error);
    }
    let require = |epoch: u64| state.require_epoch(epoch);
    let started = assign_session(
        &project,
        &project,
        &require,
        &run_id,
        &SessionExpect::None,
        Recheck::Live,
        SessionSlot::Starting,
    );
    if let Err(error) = started {
        end_failed(state, &reserved).await;
        return Err(error);
    }
    let captured = project.grant.account_epoch;
    let budget = deadline
        .remaining(Duration::from_secs(42))
        .map(|left| left.as_millis().clamp(1, MAX_CREATE_MS) as u32);
    let created = match budget {
        Ok(budget_ms) => {
            let args = StudioCanvasHarnessCreate {
                thread_id,
                project_id: project_id.clone(),
                run_id: run_id.clone(),
                account_epoch: captured,
                harness_id,
                model_id,
                budget_ms,
            };
            let supervisor = state.daemon.clone();
            state
                .blocking(deadline, Duration::from_secs(46), move || {
                    supervisor.studio_canvas_harness_create(&args)
                })
                .await
        }
        Err(error) => Err(error),
    };
    match created {
        Ok(ready) => {
            let session_id = ready.ready.binding.session_id.clone();
            let accepted = ready.run_id == run_id && ready.account_epoch == captured;
            match settle_ready(state, &reserved, &session_id, accepted).await {
                Ok(()) => Ok(json!({
                    "ready": serde_json::to_value(&ready.ready).map_err(|_| errors::unavailable())?,
                    "runId": run_id,
                })),
                Err(error) => {
                    close_refused(state, &reserved, &session_id, captured).await;
                    end_failed(state, &reserved).await;
                    Err(error)
                }
            }
        }
        Err(error) => {
            // `Starting -> None` only for a refusal that proves nothing was created, otherwise `Uncertain`.
            // A refusal here means a cleanup event already moved the slot; that outcome is kept.
            let next = if definitive_refusal(&error.code) {
                SessionSlot::None
            } else {
                SessionSlot::Uncertain
            };
            let _ = assign_session(
                &project,
                &project,
                &require,
                &run_id,
                &SessionExpect::Starting,
                Recheck::Retained,
                next,
            );
            end_failed(state, &reserved).await;
            Err(error)
        }
    }
}

/// G2 again after the create: current authority returns the SAME project, then `Starting -> Ready(id)`.
async fn settle_ready(
    state: &Arc<StudioState>,
    reserved: &Reserved,
    session_id: &str,
    accepted: bool,
) -> Result<(), ServiceError> {
    if !accepted {
        return Err(errors::unavailable());
    }
    let fresh = Deadline::command();
    let (current, _) = authority::project(state, &reserved.project.id, None, fresh).await?;
    let require = |epoch: u64| state.require_epoch(epoch);
    recheck_binding(
        &reserved.project,
        &current,
        &require,
        &reserved.run_id,
        &SessionExpect::Starting,
        Recheck::Live,
    )?;
    assign_session(
        &reserved.project,
        &current,
        &require,
        &reserved.run_id,
        &SessionExpect::Starting,
        Recheck::Live,
        SessionSlot::Ready(session_id.to_owned()),
    )
}

/// The create succeeded but the recheck refused it: close it with the binding's CAPTURED epoch.
async fn close_refused(
    state: &Arc<StudioState>,
    reserved: &Reserved,
    session_id: &str,
    captured: u64,
) {
    let project = &reserved.project;
    let never = |_: u64| Ok(());
    let _ = assign_session(
        project,
        project,
        &never,
        &reserved.run_id,
        &SessionExpect::Starting,
        Recheck::Retained,
        SessionSlot::Closing(session_id.to_owned()),
    );
    let args = StudioCanvasHarnessClose {
        thread_id: project.grant.thread_id.clone(),
        project_id: project.id.clone(),
        run_id: reserved.run_id.clone(),
        account_epoch: captured,
        session_id: session_id.to_owned(),
    };
    let supervisor = state.daemon.clone();
    let closed = state
        .blocking(Deadline::command(), Duration::from_secs(46), move || {
            supervisor.studio_canvas_harness_close(&args)
        })
        .await;
    if closed.is_ok() {
        let _ = assign_session(
            project,
            project,
            &never,
            &reserved.run_id,
            &SessionExpect::Closing(session_id.to_owned()),
            Recheck::Retained,
            SessionSlot::Closed,
        );
    }
}
