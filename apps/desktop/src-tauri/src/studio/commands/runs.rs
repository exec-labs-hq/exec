//! A renderer run id can reference only a binding retained by native Canvas startup.
use std::sync::Arc;

use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use tauri::State;

use super::canvas_reserve::Reserved;
use super::{admission, call};
use crate::studio::{
    authority,
    deadline::Deadline,
    host::errors,
    state::{Project, RunBinding, StudioState},
};

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_run_begin(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    run_id: String,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&webview, &state).await?;
    let (project, _) = authority::project(&state, &project_id, None, deadline).await?;
    begin_checked(&state, &project, &run_id, deadline).await
}

/// The existing `studio_run_begin` body after its authority check, unchanged.
async fn begin_checked(
    state: &Arc<StudioState>,
    project: &Arc<Project>,
    run_id: &str,
    deadline: Deadline,
) -> Result<Value, ServiceError> {
    let binding = transition(project, run_id, &["created"], "starting")?;
    let result = call(
        state,
        project,
        "run.begin",
        json!({"projectId":project.id,
        "runId":run_id,"actor":binding.actor}),
        deadline,
    )
    .await;
    finish(
        project,
        run_id,
        if result.is_ok() { "running" } else { "unknown" },
    );
    result
}

/// Native Canvas startup: begin the run it just reserved. The same checks and host call as
/// `studio_run_begin`, plus the requirement that current authority returns the reserved project.
pub(crate) async fn begin_run(
    state: &Arc<StudioState>,
    reserved: &Reserved,
    deadline: Deadline,
) -> Result<Value, ServiceError> {
    let (project, _) = authority::project(state, &reserved.project.id, None, deadline).await?;
    if !Arc::ptr_eq(&project, &reserved.project) {
        return Err(errors::unavailable());
    }
    begin_checked(state, &project, &reserved.run_id, deadline).await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_run_end(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    run_id: String,
    outcome: String,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&webview, &state).await?;
    if !matches!(outcome.as_str(), "completed" | "failed" | "stopped") {
        return Err(errors::invalid());
    }
    let (project, _) = authority::project(&state, &project_id, None, deadline).await?;
    end_checked(&state, &project, &run_id, &outcome, deadline).await
}

/// The existing `studio_run_end` body after its authority check, unchanged.
async fn end_checked(
    state: &Arc<StudioState>,
    project: &Arc<Project>,
    run_id: &str,
    outcome: &str,
    deadline: Deadline,
) -> Result<Value, ServiceError> {
    if !matches!(outcome, "completed" | "failed" | "stopped") {
        return Err(errors::invalid());
    }
    transition(project, run_id, &["running"], "ending")?;
    let result = call(
        state,
        project,
        "run.end",
        json!({"projectId":project.id,"runId":run_id,"outcome":outcome}),
        deadline,
    )
    .await;
    finish(
        project,
        run_id,
        if result.is_ok() { outcome } else { "unknown" },
    );
    result
}

/// Native Canvas startup and settlement: end the run it reserved.
pub(crate) async fn end_run(
    state: &Arc<StudioState>,
    reserved: &Reserved,
    outcome: &str,
    deadline: Deadline,
) -> Result<Value, ServiceError> {
    let (project, _) = authority::project(state, &reserved.project.id, None, deadline).await?;
    if !Arc::ptr_eq(&project, &reserved.project) {
        return Err(errors::unavailable());
    }
    end_checked(state, &project, &reserved.run_id, outcome, deadline).await
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_run_undo(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    project_id: String,
    run_id: String,
) -> Result<Value, ServiceError> {
    let (deadline, _admission) = admission(&webview, &state).await?;
    let (project, _) = authority::project(&state, &project_id, None, deadline).await?;
    transition(
        &project,
        &run_id,
        &["completed", "failed", "stopped"],
        "undoing",
    )?;
    let result = call(
        &state,
        &project,
        "run.undo",
        json!({"projectId":project_id,"runId":run_id}),
        deadline,
    )
    .await;
    if result.is_ok() {
        if let Some(snap) =
            state
                .jobs
                .cancel_by_run(&project_id, &run_id, project.grant.local_epoch)
        {
            crate::studio::popout::emit_studio(
                &state.app,
                "studio://export",
                snap.to_event_payload_for_project(Some(project_id.clone())),
            );
        }
    }
    finish(
        &project,
        &run_id,
        if result.is_ok() { "undone" } else { "unknown" },
    );
    result
}

fn transition(
    project: &Project,
    run_id: &str,
    from: &[&str],
    next: &str,
) -> Result<RunBinding, ServiceError> {
    super::id(run_id)?;
    let mut runs = project.runs.lock().map_err(|_| errors::unavailable())?;
    let binding = runs
        .get_mut(run_id)
        .ok_or_else(|| ServiceError::new("not_found", "This canvas run is unavailable.", false))?;
    if binding.project_id != project.id
        || binding.thread_id != project.grant.thread_id
        || binding.local_epoch != project.grant.local_epoch
        || binding.account_epoch != project.grant.account_epoch
        || binding.actor != format!("agent:{run_id}")
    {
        return Err(errors::invalid());
    }
    if !from.contains(&binding.phase.as_str()) {
        return Err(errors::busy());
    }
    binding.phase = next.to_owned();
    Ok(binding.clone())
}

fn finish(project: &Project, run_id: &str, phase: &str) {
    if let Ok(mut runs) = project.runs.lock() {
        if let Some(binding) = runs.get_mut(run_id) {
            binding.phase = phase.to_owned();
        }
    }
}
