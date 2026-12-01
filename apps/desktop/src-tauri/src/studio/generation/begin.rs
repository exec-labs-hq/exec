//! The one callable begin entry for Console and MCP (contracts 13.3 and 13.4). Order:
//! admit the slot, reserve memory (before refs or HTTP), load the catalog and saved choice,
//! resolve the model, begin in the Host, then hand the retained job to the runner. The
//! caller gets the confirmed id and placeholders promptly; the purchase runs in the background.

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Instant;

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::effects::{Effects, LiveEffects};
use super::fences::Fences;
use super::job::{Capability, GenerationJob, JobKind, Recheck};
use super::memory::reservation_units_for_kind;
use super::reads::{self, LiveReads};
use super::registry::WorkHold;
use super::request::{
    begin_args, find_asset_replay, host_request, replay_output, request_claim, retry_error_for_kind,
};
use super::runner;
use super::runner_transcribe::spawn_job_for_kind;
use crate::studio::{
    authority::Grant,
    deadline::Deadline,
    host::errors,
    state::{Project, StudioState},
};

#[path = "begin_confirm.rs"]
mod confirm;
pub(crate) use super::request::Start;
use confirm::{check_generation_target, confirm_asset, confirm_filled};
#[cfg(test)]
pub(super) use confirm::{
    confirm_for_kind, confirm_for_tests, parse_for_tests, requested_length_s,
};
#[cfg(not(test))]
use confirm::{confirm_for_kind, requested_length_s};

pub(crate) struct BeginInput {
    pub(crate) project: Arc<Project>,
    pub(crate) grant: Grant,
    pub(crate) capability: Capability,
    pub(crate) start: Start,
    pub(crate) recheck: Option<Recheck>,
    pub(crate) deadline: Deadline,
}

pub(crate) async fn begin_and_spawn(
    state: &Arc<StudioState>,
    input: BeginInput,
) -> Result<Value, ServiceError> {
    let BeginInput {
        project,
        grant,
        capability,
        start,
        recheck,
        deadline,
    } = input;
    let user = state
        .auth
        .verified_user_id()
        .ok_or_else(|| ServiceError::new("signed_out", "Sign in to continue.", false))?;
    if grant.actor != format!("person:{user}") {
        return Err(errors::unavailable());
    }
    let claim = request_claim(&user, &project.id, &start)?;
    if let Some(claim) = &claim {
        check_generation_target(JobKind::Image, project.root, false, true)?;
        if let Some(replay) =
            find_asset_replay(state, &project, claim, recheck.as_ref(), deadline).await?
        {
            return Ok(replay);
        }
    }
    // Refuse before taking an admission slot or a headless host lease: an unconfigured OSS call must not
    // occupy either, even briefly. A retry has no kind until its record is read, so it gets the neutral copy.
    if crate::oss::is_openrouter_unconfigured(&state.app) {
        return Err(crate::oss::generation_not_configured_for_kind(
            start.requested_kind(),
        ));
    }
    let slot = state.generations.admit(&user, &project)?;
    let host_lease = state.host.owned_lease();
    let live = LiveReads {
        state: state.clone(),
        project: project.clone(),
        epoch: grant.local_epoch,
    };
    // A fresh start validates its request; a retry reads and validates the failed record.
    let parsed = reads::source(&live, &start, deadline).await?;
    let job_kind = parsed.wire.job_kind();
    let asset_only = parsed.wire.asset_only;
    check_generation_target(
        job_kind,
        project.root,
        parsed.wire.place.is_some(),
        asset_only,
    )?;
    let job_deadline = Deadline(Instant::now() + job_kind.deadline());
    let count = parsed.count;
    let refs = parsed.wire.refs.clone().unwrap_or_default();
    let units = reservation_units_for_kind(job_kind, count, refs.len())?;
    let memory = state
        .generations
        .memory
        .reserve_for_kind(units, deadline, job_kind)
        .await?;
    let hold = WorkHold::new(slot, memory);
    let connection = state
        .host
        .current_connection(
            grant.local_epoch,
            project.generation.load(Ordering::Acquire),
        )
        .ok_or_else(errors::unavailable)?;
    let id = format!("gen_{}", uuid::Uuid::new_v4().simple());
    let cancel = state.generations.bind_cancel(&hold.slot, &id);
    let fences = Arc::new(Fences::live(
        state.clone(),
        project.clone(),
        connection.clone(),
        grant.clone(),
        capability.clone(),
        recheck,
        cancel.clone(),
    ));
    let job = Arc::new(GenerationJob {
        state: state.clone(),
        project: project.clone(),
        connection,
        grant: grant.clone(),
        capability,
        hold,
        id: id.clone(),
        provider_key: claim
            .as_ref()
            .and_then(|claim| claim["key"].as_str())
            .map(|key| format!("video_asset_{key}")),
        kind: job_kind,
        deadline: job_deadline,
        cancel,
        _lease: host_lease,
        fences,
    });
    job.fences.check_at(deadline).await?;
    // The fresh catalog is resolved BEFORE begin: no placeholders on a refusal.
    let resolved = reads::resolve(&live, &parsed, deadline).await?;
    let host_request = match &start {
        Start::Fresh(request) => Some(host_request(request, &parsed, &resolved)),
        Start::Retry(_) => None,
    };
    let mut begin = begin_args(
        &id,
        parsed.retry_of.as_deref(),
        host_request,
        job.actor(),
        &job.identity(),
    );
    if let Some(claim) = claim {
        begin["assetClaim"] = claim;
    }
    let reply = match send_begin(
        |args, deadline| {
            let effects = LiveEffects { job: job.clone() };
            async move { effects.host("generation.begin", args, deadline).await }
        },
        begin,
        deadline,
        job_deadline,
    )
    .await
    {
        Ok(reply) => reply,
        Err(error) => {
            let error = if parsed.retry_of.is_some() {
                retry_error_for_kind(error, job_kind)
            } else {
                error
            };
            // A timeout may hide an accepted begin: settle it as failed so no placeholder strands.
            if matches!(error.code.as_str(), "timeout" | "unavailable") {
                tauri::async_runtime::spawn(crate::studio::mcp::work::scope(
                    crate::studio::mcp::work::current(),
                    runner::settle_unknown(job.clone(), error.clone()),
                ));
            }
            return Err(error);
        }
    };
    if asset_only {
        if let Some(replay) = replay_output(&reply)? {
            return Ok(replay);
        }
    }
    let confirmed = if asset_only {
        confirm_asset(job_kind, &reply, refs.len())
    } else {
        confirm_for_kind(job_kind, &reply, usize::from(count), refs.len())
    };
    let (placeholders, held) = match confirmed {
        Ok(confirmed) => confirmed,
        Err(error) => {
            let fut = runner::settle_unknown(job.clone(), error.clone());
            tauri::async_runtime::spawn(crate::studio::mcp::work::scope(
                crate::studio::mcp::work::current(),
                fut,
            ));
            return Err(error);
        }
    };
    let filled = confirm_filled(&reply).unwrap_or_default();
    let req_len = requested_length_s(&parsed, &resolved);
    spawn_job_for_kind(
        job_kind, job, &reply, parsed, resolved, count, held, req_len,
    )?;
    let mut out = json!({"generationId":id,"placeholders":placeholders,"filled":filled});
    if let Some(clip) = reply.get("clip").and_then(Value::as_str) {
        out["clip"] = json!(clip);
    }
    Ok(out)
}
/// The initial `generation.begin` call (contracts 13.7). `initial` is the caller's admission
/// deadline and `job` the original 150-second job deadline.
pub(in crate::studio) async fn send_begin<F, Fut>(
    host: F,
    begin: Value,
    initial: Deadline,
    job: Deadline,
) -> Result<Value, ServiceError>
where
    F: FnOnce(Value, Deadline) -> Fut,
    Fut: std::future::Future<Output = Result<Value, ServiceError>>,
{
    let _ = job;
    host(begin, initial).await
}
