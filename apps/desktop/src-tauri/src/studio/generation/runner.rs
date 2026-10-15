//! The background paid-generation runner (contracts 13.1, 13.2, 13.3, 13.4 and 13.6).
//!
//! `drive` is the existing runner moved behind the private `Effects` seam: one POST, sent once
//! with the generation id as its idempotency key. Any error after the request is dispatched is
//! a possibly charged, unknown outcome: it is settled as failed and never retried or
//! repurchased, and no cost is invented. A provider-reported cost survives a later local
//! failure. Progress writes are at most count + 1: an initial 0, then one per image.

use std::sync::Arc;
use std::time::Instant;

use exec_domain::cloud_api::ImageProfile;
use exec_domain::reliability::ServiceError;
use serde_json::{json, Map, Value};

use super::effects::{Effects, LiveEffects};
use super::fences::Fences;
use super::job::{GenerationJob, JOB_DEADLINE};
use super::outputs;
use crate::studio::{deadline::Deadline, host::errors};

const FAILURE_GRACE: std::time::Duration = std::time::Duration::from_secs(10);

pub(crate) struct Plan {
    pub(crate) count: usize,
    pub(crate) prompt: String,
    pub(crate) model: String,
    pub(crate) params: Map<String, Value>,
    /// Stored references as (hash, ext), exactly as the Host confirmed them.
    pub(crate) refs: Vec<(String, String)>,
}

/// Runs to a terminal Host state. The job (slot, memory) drops only when this returns.
pub(crate) async fn run(job: Arc<GenerationJob>, plan: Plan) {
    let effects = LiveEffects { job: job.clone() };
    let mut cost = None;
    if let Err(error) = drive(
        &job.fences,
        &effects,
        &job.id,
        job.deadline,
        &plan,
        &mut cost,
    )
    .await
    {
        settle_failed(&effects, &job.id, &error, cost).await;
    }
    job.state.generations.notify_changed();
}

/// A begin whose outcome is unknown: fail it if it exists. A missing record is ignored.
pub(crate) async fn settle_unknown(job: Arc<GenerationJob>, error: ServiceError) {
    let effects = LiveEffects { job: job.clone() };
    settle_failed(&effects, &job.id, &error, None).await;
    job.state.generations.notify_changed();
}

fn progress(id: &str, done: usize) -> Value {
    json!({"generationId":id,"done":done})
}

/// The runner body. Full authority is checked before the reference, decode and install effects
/// and after installation; `host` and `post` carry their own fences.
pub(super) async fn drive(
    fences: &Fences,
    effects: &dyn Effects,
    id: &str,
    deadline: Deadline,
    plan: &Plan,
    cost: &mut Option<String>,
) -> Result<(), ServiceError> {
    effects
        .host("generation.progress", progress(id, 0), deadline)
        .await?;
    fences.check_at(deadline).await?;
    let references = if plan.refs.is_empty() {
        Vec::new()
    } else {
        effects.read_refs(plan.refs.clone()).await?
    };
    let mut body =
        json!({"model":plan.model,"prompt":plan.prompt,"n":plan.count,"params":plan.params});
    if !references.is_empty() {
        body["input_references"] = Value::Array(references);
    }
    fences.check_at(deadline).await?;
    let count = u8::try_from(plan.count).map_err(|_| errors::invalid())?;
    let profile = ImageProfile::within(deadline.remaining(JOB_DEADLINE)?, count)?;
    // From here the purchase may have happened. No retry, ever.
    let posted = effects.post(body, id.to_owned(), profile).await;
    // Contracts 13.9: whatever came back, the rest (store, register, complete or fail) is the
    // retained trusted path and no longer needs the starting client or run to be live.
    fences.retain_paid();
    let response = posted?;
    *cost = outputs::reported_cost(&response);
    let partial = response.is_partial();
    fences.check_at(deadline).await?;
    let images = effects.decode(response, plan.count).await?;
    let mut installed = Vec::new();
    for output in images {
        fences.check_at(deadline).await?;
        let media = effects.install(output).await?;
        let registered = effects
            .host(
                "media.register",
                json!({"hash":media.hash,"ext":media.ext,"mime":media.mime,"bytes":media.bytes,
                "width":media.width,"height":media.height,"source":media.source}),
                deadline,
            )
            .await?;
        if registered
            .as_object()
            .is_none_or(|object| !object.is_empty())
        {
            return Err(errors::unavailable());
        }
        effects.remember(media.clone())?;
        installed.push(media);
        fences.check_at(deadline).await?;
        effects
            .host(
                "generation.progress",
                progress(id, installed.len()),
                deadline,
            )
            .await?;
    }
    let outputs: Vec<Value> = installed
        .iter()
        .map(|media| json!({"hash":media.hash,"ext":media.ext,"width":media.width,"height":media.height}))
        .collect();
    let mut complete = json!({"generationId":id,"outputs":outputs});
    if partial {
        complete["partial"] = json!(true);
    }
    if let Some(cost) = cost.as_deref() {
        complete["costUsd"] = json!(cost);
    }
    effects
        .host("generation.complete", complete, deadline)
        .await?;
    Ok(())
}

/// Terminal failure with its own short grace deadline. Whether the write may proceed on
/// anything more than the same live connection is the recorded repair of `settle_failure`.
async fn settle_failed(
    effects: &dyn Effects,
    id: &str,
    error: &ServiceError,
    cost: Option<String>,
) {
    let mut args = json!({"generationId":id,"code":error.code,"message":error.message});
    if let Some(cost) = cost {
        args["costUsd"] = json!(cost);
    }
    let _ = effects
        .fail(args, Deadline(Instant::now() + FAILURE_GRACE))
        .await;
}
