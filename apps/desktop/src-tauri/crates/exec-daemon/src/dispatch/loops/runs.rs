//! Person-initiated Loop Run admission.

use exec_domain::reliability::ServiceError;
use exec_domain::store::runs::{LoopRunAdmission, LoopRunSkipReason};
use serde::{Deserialize, Serialize};

use super::support::{invalid_request, loop_unavailable, storage_error};
use crate::dispatch::support::{decode, to_json};
use crate::dispatch::RequestContext;
use crate::services::Services;

const DEFAULT_MAX_RUN_SECONDS: i64 = 3_600;

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    start(services, context, decode(payload)?)
}

fn start(
    services: &Services,
    context: &RequestContext,
    args: RunStartArgs,
) -> Result<serde_json::Value, ServiceError> {
    let max_run_seconds = services
        .store
        .loop_run_max_seconds(&context.principal.user_id, &args.loop_id)
        .map_err(storage_error)?
        .unwrap_or(DEFAULT_MAX_RUN_SECONDS);
    let outcome = services
        .store
        .admit_manual_loop_run(
            &context.principal.user_id,
            &args.loop_id,
            &args.request_id,
            max_run_seconds,
            services.now_ms(),
        )
        .map_err(admission_error)?;
    materialize_admitted_run(services, context, &outcome)?;
    services.loop_runtime.wake();
    to_json(&RunStartOutcome::from(outcome))
}

fn materialize_admitted_run(
    services: &Services,
    context: &RequestContext,
    outcome: &LoopRunAdmission,
) -> Result<(), ServiceError> {
    let run_id = match outcome {
        LoopRunAdmission::Admitted(run) | LoopRunAdmission::Existing(run) => Some(&run.id),
        LoopRunAdmission::Skipped(_) => None,
    };
    if let Some(run_id) = run_id {
        services
            .store
            .materialize_run_artifacts(&context.principal.user_id, run_id)
            .map_err(storage_error)?;
    }
    Ok(())
}

fn admission_error(error: String) -> ServiceError {
    match error.as_str() {
        "Loop is unavailable." => loop_unavailable(),
        "Run input is not valid." => invalid_request("That Run request is not valid."),
        _ => storage_error(error),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct RunStartArgs {
    loop_id: String,
    request_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RunStartOutcome {
    run_id: Option<String>,
    admitted: bool,
    reason_code: Option<&'static str>,
}

impl From<LoopRunAdmission> for RunStartOutcome {
    fn from(outcome: LoopRunAdmission) -> Self {
        match outcome {
            LoopRunAdmission::Admitted(run) => Self {
                run_id: Some(run.id),
                admitted: true,
                reason_code: None,
            },
            LoopRunAdmission::Existing(run) => Self {
                run_id: Some(run.id),
                admitted: false,
                reason_code: Some("already_running"),
            },
            LoopRunAdmission::Skipped(reason) => Self {
                run_id: None,
                admitted: false,
                reason_code: Some(skip_reason_code(reason)),
            },
        }
    }
}

fn skip_reason_code(reason: LoopRunSkipReason) -> &'static str {
    match reason {
        LoopRunSkipReason::NoActiveRepositoryThread => "no_active_repository_thread",
        LoopRunSkipReason::RunStillActive | LoopRunSkipReason::RunAlreadyQueued => {
            "already_running"
        }
    }
}

#[cfg(test)]
#[path = "runs_tests.rs"]
mod tests;
