//! `video_render_status` and `video_render_cancel` MCP handlers and status projection (`SL16`).

use std::sync::Arc;
use std::time::{Duration, Instant};

use exec_daemon::wire::WireToolContext;
use exec_domain::reliability::ServiceError;
use exec_mcp_protocol::tool::ToolOutput;
use serde_json::{json, Map, Value};

use super::super::authority_call::Recheck;
use super::super::host_call::{open_video, verify_run, Failure};
use super::super::video_call::check_write_allowed;
use crate::studio::{
    deadline::Deadline,
    host::errors as host_errors,
    popout,
    state::StudioState,
    video::{
        job::{
            registry::{JobRegistry, JobSnapshot},
            state::JobState,
        },
        validate_job_id,
    },
};

#[derive(Clone, Debug, PartialEq)]
pub(in crate::studio::mcp) struct RenderStatusArgs {
    pub(in crate::studio::mcp) job: String,
    pub(in crate::studio::mcp) wait_s: f64,
}

pub(in crate::studio::mcp) fn parse_render_status_args(
    args: &Map<String, Value>,
) -> Result<RenderStatusArgs, ServiceError> {
    let job = args
        .get("job")
        .and_then(Value::as_str)
        .filter(|id| validate_job_id(id))
        .ok_or_else(host_errors::invalid)?
        .to_owned();
    let wait_s = match args.get("wait_s") {
        None => 0.0,
        Some(raw) => {
            let w = raw.as_f64().ok_or_else(host_errors::invalid)?;
            if !w.is_finite() || !(0.0..=25.0).contains(&w) {
                return Err(host_errors::invalid());
            }
            w
        }
    };
    Ok(RenderStatusArgs { job, wait_s })
}

pub(in crate::studio::mcp) fn parse_render_cancel_args(
    args: &Map<String, Value>,
) -> Result<String, ServiceError> {
    args.get("job")
        .and_then(Value::as_str)
        .filter(|id| validate_job_id(id))
        .map(str::to_owned)
        .ok_or_else(host_errors::invalid)
}

pub(in crate::studio::mcp) fn build_render_status_value(snap: &JobSnapshot) -> Value {
    let status = snap.to_status_payload();
    let (state, phase) = match snap.state {
        JobState::Done => ("done", None),
        JobState::Cancelled => ("cancelled", None),
        JobState::Failed(_) => ("failed", None),
        other => ("running", Some(other.wire_name())),
    };
    let mut obj = Map::new();
    obj.insert("state".into(), json!(state));
    if let Some(p) = phase {
        obj.insert("phase".into(), json!(p));
    }
    obj.insert("pct".into(), json!(snap.pct));
    if let Some(err) = status.error {
        obj.insert(
            "error".into(),
            json!({
                "code": err.code,
                "message": err.message,
            }),
        );
    }
    if let Some(out) = status.output {
        let duration_s = ((out.duration_ms as f64) / 1000.0 * 1000.0).round() / 1000.0;
        obj.insert(
            "output".into(),
            json!({
                "name": out.file_name,
                "size_bytes": out.bytes,
                "duration_s": duration_s,
            }),
        );
    }
    Value::Object(obj)
}

pub(in crate::studio::mcp) async fn wait_for_scoped_render_status(
    registry: &Arc<JobRegistry>,
    job_id: &str,
    project_id: &str,
    epoch: u64,
    wait_s: f64,
) -> Result<JobSnapshot, ServiceError> {
    let wait = Duration::from_secs_f64(wait_s.clamp(0.0, 25.0));
    registry
        .wait_terminal_scoped(job_id, project_id, epoch, wait)
        .await
        .ok_or_else(|| ServiceError::new("not_found", "That render job was not found.", false))
}

pub(in crate::studio::mcp) fn cancel_scoped_render_job(
    registry: &Arc<JobRegistry>,
    job_id: &str,
    project_id: &str,
    epoch: u64,
) -> Result<(JobSnapshot, bool), ServiceError> {
    registry
        .cancel_scoped(job_id, project_id, epoch)
        .map_err(|_| ServiceError::new("not_found", "That render job was not found.", false))
}

pub(in crate::studio::mcp) async fn run_render_status(
    state: &Arc<StudioState>,
    session: &str,
    context: &WireToolContext,
    args: &Map<String, Value>,
    deadline: Deadline,
    epoch: u64,
    slot: &mut Option<Recheck>,
) -> Result<ToolOutput, Failure> {
    let parsed = parse_render_status_args(args)?;
    let opened = open_video(state, session, context, args, deadline, epoch, slot).await?;
    let remaining = deadline
        .0
        .saturating_duration_since(Instant::now())
        .saturating_sub(Duration::from_millis(500));
    let capped_wait_s = parsed.wait_s.min(remaining.as_secs_f64());
    let snap = wait_for_scoped_render_status(
        &state.jobs,
        &parsed.job,
        &opened.project.id,
        opened.grant.local_epoch,
        capped_wait_s,
    )
    .await?;
    (opened.recheck)(deadline).await?;
    Ok(ToolOutput::from(build_render_status_value(&snap)))
}

pub(in crate::studio::mcp) async fn run_render_cancel(
    state: &Arc<StudioState>,
    session: &str,
    context: &WireToolContext,
    args: &Map<String, Value>,
    deadline: Deadline,
    epoch: u64,
    slot: &mut Option<Recheck>,
) -> Result<ToolOutput, Failure> {
    let job = parse_render_cancel_args(args)?;
    let opened = open_video(state, session, context, args, deadline, epoch, slot).await?;
    check_write_allowed(opened.grant.read_only)?;
    if let Some(run_id) = opened.authority.run_id.as_deref() {
        verify_run(&opened.project, run_id, &opened.authority)?;
    }
    let (snap, was_active) = cancel_scoped_render_job(
        &state.jobs,
        &job,
        &opened.project.id,
        opened.grant.local_epoch,
    )?;
    if was_active {
        popout::emit_studio(
            &state.app,
            "studio://export",
            snap.to_event_payload_for_project(Some(opened.project.id.clone())),
        );
    }
    (opened.recheck)(deadline).await?;
    let cancelled = was_active || snap.state == JobState::Cancelled;
    Ok(ToolOutput::from(json!({ "cancelled": cancelled })))
}

#[allow(clippy::too_many_arguments)]
pub(in crate::studio::mcp) async fn dispatch_heavy_or_render(
    tool: &str,
    state: &Arc<StudioState>,
    session: &str,
    context: &WireToolContext,
    args: &Map<String, Value>,
    deadline: Deadline,
    epoch: u64,
    slot: &mut Option<Recheck>,
) -> Result<ToolOutput, Failure> {
    let cap = |secs: u64| Deadline(deadline.0.min(Instant::now() + Duration::from_secs(secs)));
    match tool {
        "video_motion_check" => {
            super::super::video_motion_check::run_motion_check(
                state,
                session,
                context,
                args,
                cap(60),
                epoch,
                slot,
            )
            .await
        }
        "video_timeline_look" => {
            super::super::video_timeline_look::run_timeline_look(
                state,
                session,
                context,
                args,
                cap(60),
                epoch,
                slot,
            )
            .await
        }
        "video_render_start" => {
            super::run_render_start(state, session, context, args, cap(15), epoch, slot).await
        }
        "video_render_status" => {
            run_render_status(state, session, context, args, cap(30), epoch, slot).await
        }
        "video_render_cancel" => {
            run_render_cancel(state, session, context, args, cap(15), epoch, slot).await
        }
        "video_project_package" => {
            super::super::video_project_package::run(
                state, session, context, args, deadline, epoch, slot,
            )
            .await
        }
        "video_media_import" => {
            super::super::video_media_import::run(
                state,
                session,
                context,
                args,
                cap(30),
                epoch,
                slot,
            )
            .await
        }
        _ => Err(host_errors::invalid().into()),
    }
}
