//! `video_render_start` MCP handler and export job launch (`SL16`).

use std::sync::Arc;

use exec_daemon::wire::WireToolContext;
use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::tool::ToolOutput;
use serde_json::{json, Map, Value};

#[path = "video_render_status.rs"]
mod status;
pub(super) use status::*;

use super::authority_call::Recheck;
use super::host_call::{open_video, verify_run, Failure};
use super::video_call::check_write_allowed;
use crate::studio::{
    commands::call_checked,
    deadline::Deadline,
    host::errors as host_errors,
    popout,
    state::{Project, RunBinding, StudioState},
    video::{
        commands::export_types::{
            parse_host_start_plan, valid_custom_name, valid_export_fps, valid_export_quality,
            AGENT_BUSY_EXPORT_MESSAGE,
        },
        helper::{resolve_helper_binary, HelperConfig},
        helper_call::BUSY_RENDER_MESSAGE,
        job::{
            precheck::{OsSystemProbe, SystemProbe, MIN_AVAILABLE_MEMORY_BYTES},
            registry::RegistryError,
            run::run_export_job,
            run_types::{ExportRunDeps, RevealMetaInput},
            state::JobErrorCode,
        },
    },
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct RenderStartArgs {
    pub(super) size: String,
    pub(super) fps: Option<u32>,
    pub(super) quality: String,
    pub(super) name: Option<String>,
}

pub(super) fn parse_render_start_args(
    args: &Map<String, Value>,
) -> Result<RenderStartArgs, ServiceError> {
    let size = match args.get("size") {
        None => "project".to_owned(),
        Some(Value::String(s)) if matches!(s.as_str(), "project" | "1080p" | "4k") => s.clone(),
        Some(_) => return Err(host_errors::invalid()),
    };
    let fps = match args.get("fps") {
        None => None,
        Some(raw) => {
            let v = raw
                .as_u64()
                .and_then(|n| u32::try_from(n).ok())
                .filter(|&n| valid_export_fps(n))
                .ok_or_else(host_errors::invalid)?;
            Some(v)
        }
    };
    let quality = match args.get("quality") {
        None => "standard".to_owned(),
        Some(Value::String(q)) if valid_export_quality(q) => q.clone(),
        Some(_) => return Err(host_errors::invalid()),
    };
    let name = match args.get("name") {
        None => None,
        Some(Value::String(n)) if valid_custom_name(n) => Some(n.clone()),
        Some(_) => return Err(host_errors::invalid()),
    };
    Ok(RenderStartArgs {
        size,
        fps,
        quality,
        name,
    })
}

fn has_conflicting_project_run(
    project: &Project,
    caller_actor: &str,
) -> Result<bool, ServiceError> {
    let runs = project
        .runs
        .lock()
        .map_err(|_| host_errors::unavailable())?;
    Ok(runs
        .values()
        .any(|b| b.actor != caller_actor && RunBinding::blocks_replacement(b)))
}

pub(super) async fn run_render_start(
    state: &Arc<StudioState>,
    session: &str,
    context: &WireToolContext,
    args: &Map<String, Value>,
    deadline: Deadline,
    epoch: u64,
    slot: &mut Option<Recheck>,
) -> Result<ToolOutput, Failure> {
    let parsed = parse_render_start_args(args)?;
    let opened = open_video(state, session, context, args, deadline, epoch, slot).await?;
    check_write_allowed(opened.grant.read_only)?;
    if let Some(run_id) = opened.authority.run_id.as_deref() {
        verify_run(&opened.project, run_id, &opened.authority)?;
    }
    if has_conflicting_project_run(&opened.project, &opened.authority.actor)? {
        return Err(ServiceError::new("agent_busy", AGENT_BUSY_EXPORT_MESSAGE, true).into());
    }
    if OsSystemProbe
        .available_memory_bytes()
        .is_ok_and(|avail| avail < MIN_AVAILABLE_MEMORY_BYTES)
    {
        return Err(ServiceError::new(
            "not_enough_memory",
            JobErrorCode::NotEnoughMemory.user_message(),
            false,
        )
        .into());
    }

    let exe = resolve_helper_binary().map_err(|_| {
        ServiceError::new(
            "engine_unavailable",
            "Media processing is unavailable in this build.",
            false,
        )
    })?;
    let job_id = format!("exp_{}", uuid::Uuid::new_v4().simple());
    let guard = state
        .jobs
        .start_heavy_scoped(
            &job_id,
            Some(opened.grant.local_epoch),
            Some(&opened.project.id),
            opened.authority.run_id.as_deref(),
        )
        .map_err(|err| match err {
            RegistryError::Busy => ServiceError::new("busy", BUSY_RENDER_MESSAGE, true),
            other => other.to_service_error(),
        })?;

    let mut host_args = json!({
        "projectId": opened.project.id,
        "mode": "start",
        "callerActor": opened.authority.actor,
        "size": parsed.size,
        "quality": parsed.quality,
    });
    if let Some(fps) = parsed.fps {
        host_args["fps"] = json!(fps);
    }
    let host_plan = match call_checked(
        state,
        &opened.project,
        "timeline.export_plan",
        host_args,
        deadline,
        |d| (opened.recheck)(d),
    )
    .await
    {
        Ok(plan) => plan,
        Err(err) => {
            guard.abort_unstarted();
            return Err(Failure::Late(err));
        }
    };

    let est_s = host_plan
        .get("estimate")
        .and_then(|e| e.get("estSeconds"))
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    let reveal_meta = RevealMetaInput {
        thread_id: opened.grant.thread_id.clone(),
        local_epoch: opened.grant.local_epoch,
        account_epoch: opened.grant.account_epoch,
    };
    let job_req = match parse_host_start_plan(
        host_plan,
        job_id.clone(),
        opened.project.id.clone(),
        parsed.name,
        None,
        reveal_meta,
    ) {
        Ok(req) => req,
        Err(err) => {
            guard.abort_unstarted();
            return Err(err.into());
        }
    };
    let motion_spans = job_req.motion_spans.len();
    let media_for_src = state.media.clone();
    let proj_for_src = opened.project.clone();
    let state_for_done = state.clone();
    let state_for_ev = state.clone();
    let pid_for_done = opened.project.id.clone();
    let pid_for_ev = opened.project.id.clone();
    let local_epoch = opened.grant.local_epoch;
    let account_epoch = opened.grant.account_epoch;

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
                let _host_lease = st.host.owned_lease();
                st.require_epoch(local_epoch)?;
                let reg = st.media.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    reg.register_export_handle(&pid, local_epoch, account_epoch, &final_path)
                })
                .await
                .map_err(|_| host_errors::unavailable())?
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

    Ok(ToolOutput::from(json!({
        "job": job_id,
        "estimate": {
            "motion_spans": motion_spans,
            "est_s": (est_s * 10.0).round() / 10.0,
        },
    })))
}
