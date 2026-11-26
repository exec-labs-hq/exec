//! Console Tauri IPC commands for video export (`studio_export_*`, `SL15`).
use crate::ui_webview::CallerWebview;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::ipc::Request;
use tauri::State;

use super::export_types::{
    check_export_surface, decode_estimate_args, decode_job_id_args, decode_start_args,
    ensure_export_folder_granted, has_active_project_run, parse_host_start_plan,
    validate_estimate_response, AGENT_BUSY_EXPORT_MESSAGE, CANCEL_DEADLINE, ESTIMATE_DEADLINE,
    REVEAL_DEADLINE, START_DEADLINE, STATUS_DEADLINE,
};
use crate::studio::video::helper::{resolve_helper_binary, HelperConfig};
use crate::studio::video::job::{
    precheck::OsSystemProbe,
    registry::RegistryError,
    run::run_export_job,
    run_types::{ExportRunDeps, RevealMetaInput},
    save::reveal_in_finder,
};
use crate::studio::{
    authority,
    authority_observation::AuthorityClock,
    commands::{admission_with_deadline, call},
    host::errors,
    popout,
    state::StudioState,
};
fn current_studio_epoch(state: &StudioState) -> Result<u64, ServiceError> {
    let epoch = state.auth.transition_epoch();
    state.require_epoch(epoch)?;
    Ok(epoch)
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_export_estimate(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    request: Request<'_>,
) -> Result<Value, ServiceError> {
    let args = decode_estimate_args(request.body())?;
    let (deadline, _admission) =
        admission_with_deadline(&webview, &state, ESTIMATE_DEADLINE).await?;
    let (project, _) =
        authority::project_readable(&state, &args.project_id, None, deadline).await?;
    check_export_surface(&project)?;
    let value = call(
        &state,
        &project,
        "timeline.export_plan",
        json!({
            "projectId": args.project_id,
            "mode": "estimate",
            "size": args.size,
            "fps": args.fps,
            "quality": args.quality,
        }),
        deadline,
    )
    .await?;
    validate_estimate_response(&value)?;
    Ok(value)
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_export_start(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    request: Request<'_>,
) -> Result<Value, ServiceError> {
    let args = decode_start_args(request.body())?;
    let requested_folder = ensure_export_folder_granted(args.folder.as_deref())?;
    let (deadline, _admission) = admission_with_deadline(&webview, &state, START_DEADLINE).await?;
    let (project, grant) =
        authority::project_readable(&state, &args.project_id, Some(&args.client_id), deadline)
            .await?;
    check_export_surface(&project)?;
    if has_active_project_run(&project)? {
        return Err(ServiceError::new(
            "agent_busy",
            AGENT_BUSY_EXPORT_MESSAGE,
            true,
        ));
    }

    let job_id = format!("exp_{}", uuid::Uuid::new_v4().simple());
    let guard = state
        .jobs
        .start_heavy_scoped(
            &job_id,
            Some(grant.local_epoch),
            Some(&args.project_id),
            None,
        )
        .map_err(|err| match err {
            RegistryError::Busy => ServiceError::new(
                "busy",
                crate::studio::video::job::state::BUSY_EXPORT_MESSAGE,
                true,
            ),
            other => other.to_service_error(),
        })?;

    let host_plan = match call(
        &state,
        &project,
        "timeline.export_plan",
        json!({
            "projectId": args.project_id,
            "mode": "start",
            "size": args.size,
            "fps": args.fps,
            "quality": args.quality,
        }),
        deadline,
    )
    .await
    {
        Ok(plan) => plan,
        Err(err) => {
            guard.abort_unstarted();
            return Err(err);
        }
    };
    // Host call scope ended here: zero Studio Host lease is held while capturing or encoding.

    let exe = match resolve_helper_binary() {
        Ok(bin) => bin,
        Err(_) => {
            guard.abort_unstarted();
            return Err(errors::unavailable());
        }
    };
    let reveal_meta = RevealMetaInput {
        thread_id: grant.thread_id.clone(),
        local_epoch: grant.local_epoch,
        account_epoch: grant.account_epoch,
    };
    let job_req = match parse_host_start_plan(
        host_plan,
        job_id.clone(),
        args.project_id.clone(),
        args.name,
        requested_folder,
        reveal_meta,
    ) {
        Ok(req) => req,
        Err(err) => {
            guard.abort_unstarted();
            return Err(err);
        }
    };

    let media_for_src = state.media.clone();
    let proj_for_src = project.clone();
    let state_for_done = state.inner().clone();
    let state_for_ev = state.inner().clone();
    let pid_for_ev = args.project_id.clone();
    let pid_for_done = args.project_id;
    let local_epoch = grant.local_epoch;
    let account_epoch = grant.account_epoch;

    let deps = ExportRunDeps {
        config: HelperConfig::new(exe, state.app_data_dir.clone()),
        derive: Some(state.derive.clone()),
        probe: Arc::new(OsSystemProbe),
        resolve_source: Arc::new(move |hash, ext| {
            if ext.eq_ignore_ascii_case("woff2") {
                media_for_src.resolve_font_path(&proj_for_src, hash)
            } else {
                media_for_src.resolve_media_path(&proj_for_src, hash, ext)
            }
        }),
        on_complete: Arc::new(move |final_path| {
            let st = state_for_done.clone();
            let pid = pid_for_done.clone();
            Box::pin(async move {
                // Brief host/registry lease at completion to register the viewer handle.
                let _host_lease = st.host.owned_lease();
                st.require_epoch(local_epoch)?;
                let reg = st.media.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    reg.register_export_handle(&pid, local_epoch, account_epoch, &final_path)
                })
                .await
                .map_err(|_| errors::unavailable())?
            })
        }),
        on_event: Arc::new(move |mut payload| {
            if payload.project_id.is_none() {
                payload.project_id = Some(pid_for_ev.clone());
            }
            if state_for_ev.require_epoch(local_epoch).is_ok() {
                popout::emit_studio(&state_for_ev.app, "studio://export", payload);
            }
        }),
    };

    tauri::async_runtime::spawn(async move {
        let _ = run_export_job(guard, job_req, deps).await;
    });

    Ok(json!({ "jobId": job_id }))
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_export_cancel(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    request: Request<'_>,
) -> Result<Value, ServiceError> {
    let args = decode_job_id_args(request.body())?;
    let (_deadline, _admission) =
        admission_with_deadline(&webview, &state, CANCEL_DEADLINE).await?;
    let epoch = current_studio_epoch(&state)?;
    match state.jobs.cancel_snapshot_for_epoch(&args.job_id, epoch) {
        Ok(snap) => {
            popout::emit_studio(&state.app, "studio://export", snap.to_event_payload());
            Ok(json!({}))
        }
        Err(RegistryError::NotFound)
            if state.jobs.status_for_epoch(&args.job_id, epoch).is_some() =>
        {
            Ok(json!({}))
        }
        Err(_) => Err(ServiceError::new(
            "not_found",
            "Export job was not found.",
            false,
        )),
    }
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_export_status(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    request: Request<'_>,
) -> Result<Value, ServiceError> {
    let args = decode_job_id_args(request.body())?;
    let (_deadline, _admission) =
        admission_with_deadline(&webview, &state, STATUS_DEADLINE).await?;
    let epoch = current_studio_epoch(&state)?;
    let snap = state
        .jobs
        .status_for_epoch(&args.job_id, epoch)
        .ok_or_else(|| ServiceError::new("not_found", "Export job was not found.", false))?;
    serde_json::to_value(snap.to_status_payload()).map_err(|_| errors::unavailable())
}

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn studio_export_reveal(
    webview: CallerWebview,
    state: State<'_, Arc<StudioState>>,
    request: Request<'_>,
) -> Result<Value, ServiceError> {
    let args = decode_job_id_args(request.body())?;
    let (deadline, _admission) = admission_with_deadline(&webview, &state, REVEAL_DEADLINE).await?;
    let epoch = current_studio_epoch(&state)?;
    let target = state
        .jobs
        .reveal_target_for_epoch(&args.job_id, epoch)
        .ok_or_else(|| ServiceError::new("not_found", "Export file is unavailable.", false))?;
    let grant = authority::authorize_readable_observed(
        &state,
        &target.thread_id,
        deadline,
        AuthorityClock::inert(),
    )
    .await?;
    if grant.local_epoch != target.local_epoch || grant.account_epoch != target.account_epoch {
        return Err(errors::unavailable());
    }
    state.require_epoch(target.local_epoch)?;
    reveal_in_finder(&target.output_path).await?;
    Ok(json!({}))
}
