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
use super::request::{begin_args, host_request, retry_error};
use super::runner::{self, Plan};
use super::runner_audio::{self, AudioPlan};
use crate::studio::{
    authority::Grant,
    deadline::Deadline,
    host::errors,
    manifest,
    state::{Project, StudioState},
    validation,
};

pub(crate) use super::request::Start;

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
        .verified_principal_parts()
        .map(|parts| parts.0)
        .ok_or_else(|| ServiceError::new("signed_out", "Sign in to continue.", false))?;
    if grant.actor != format!("person:{user}") {
        return Err(errors::unavailable());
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
    let fences = Arc::new(Fences::live(
        state.clone(),
        project.clone(),
        connection.clone(),
        grant.clone(),
        capability.clone(),
        recheck,
    ));
    let job = Arc::new(GenerationJob {
        state: state.clone(),
        project: project.clone(),
        connection,
        grant: grant.clone(),
        capability,
        hold,
        id: id.clone(),
        kind: job_kind,
        deadline: job_deadline,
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
    let begin = begin_args(
        &id,
        parsed.retry_of.as_deref(),
        host_request,
        job.actor(),
        &job.identity(),
    );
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
                retry_error(error)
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
    let (placeholders, held) =
        match confirm_for_kind(job_kind, &reply, usize::from(count), refs.len()) {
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
    if job_kind == JobKind::Audio {
        let req_len = requested_length_s(&parsed, &resolved);
        let plan = AudioPlan {
            kind: parsed.wire.media_kind().to_owned(),
            prompt: (!parsed.wire.prompt.is_empty()).then_some(parsed.wire.prompt),
            text: parsed.wire.text,
            model: resolved.model,
            params: resolved.params,
            requested_length_s: req_len,
            refs: held,
        };
        tauri::async_runtime::spawn(crate::studio::mcp::work::scope(
            crate::studio::mcp::work::current(),
            runner_audio::run(job, plan),
        ));
    } else {
        let plan = Plan {
            count: usize::from(count),
            prompt: parsed.wire.prompt,
            model: resolved.model,
            params: resolved.params,
            refs: held,
        };
        tauri::async_runtime::spawn(crate::studio::mcp::work::scope(
            crate::studio::mcp::work::current(),
            runner::run(job, plan),
        ));
    }
    Ok(json!({"generationId":id,"placeholders":placeholders,"filled":filled}))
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

type Confirmed = (Vec<String>, Vec<(String, String)>);

#[cfg(test)]
pub(super) fn confirm_for_tests(
    reply: &Value,
    count: usize,
    refs: usize,
) -> Result<Confirmed, ServiceError> {
    confirm_for_kind(JobKind::Image, reply, count, refs)
}

fn confirm_for_kind(
    kind: JobKind,
    reply: &Value,
    count: usize,
    refs: usize,
) -> Result<Confirmed, ServiceError> {
    let ids = reply
        .get("placeholders")
        .and_then(Value::as_array)
        .filter(|ids| ids.len() == count)
        .ok_or_else(errors::unavailable)?;
    let mut placeholders = Vec::new();
    for id in ids {
        let id = id.as_str().ok_or_else(errors::unavailable)?;
        validation::id(id)?;
        placeholders.push(id.to_owned());
    }
    let stored = reply
        .get("refs")
        .and_then(Value::as_array)
        .filter(|stored| stored.len() == refs)
        .ok_or_else(errors::unavailable)?;
    let mut held = Vec::new();
    for item in stored {
        let hash = item
            .get("hash")
            .and_then(Value::as_str)
            .ok_or_else(errors::unavailable)?;
        let ext = item
            .get("ext")
            .and_then(Value::as_str)
            .ok_or_else(errors::unavailable)?;
        let valid_ref = match kind {
            JobKind::Image => manifest::image_reference(hash, ext),
            JobKind::Audio => manifest::audio_reference(hash, ext),
        };
        if !valid_ref {
            return Err(errors::unavailable());
        }
        held.push((hash.to_owned(), ext.to_owned()));
    }
    Ok((placeholders, held))
}

fn confirm_filled(reply: &Value) -> Option<Vec<Value>> {
    let items = reply.get("filled")?.as_array()?;
    items
        .iter()
        .map(|item| {
            let id = item.get("id")?.as_str()?;
            validation::id(id).ok()?;
            let name = item.get("name")?.as_str()?;
            let kind = item.get("type")?.as_str()?;
            Some(json!({"id": id, "name": name, "type": kind}))
        })
        .collect()
}

pub(super) fn requested_length_s(
    _parsed: &super::request::Parsed,
    resolved: &super::catalog::Resolved,
) -> Option<u64> {
    let val = resolved.params.get("length_s")?;
    val.as_u64().filter(|v| *v >= 1).or_else(|| {
        val.as_f64()
            .filter(|v| v.is_finite() && *v >= 1.0)
            .map(|v| v.round() as u64)
    })
}

#[cfg(test)]
pub(super) fn parse_for_tests(request: &Value) -> Result<u8, ServiceError> {
    super::request::parse(request).map(|(_, count)| count)
}
