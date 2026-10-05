//! Person-initiated Loop Run admission.

use exec_domain::reliability::ServiceError;
use exec_domain::store::runs::LoopRunAdmission;
use serde::{Deserialize, Serialize};

use super::support::{invalid_request, loop_unavailable, storage_error};
use crate::dispatch::support::{decode, to_json};
use crate::dispatch::RequestContext;
use crate::services::Services;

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
    let outcome = services
        .store
        .admit_manual_loop_run(
            &context.principal.user_id,
            &args.loop_id,
            &args.request_id,
            services.now_ms(),
        )
        .map_err(admission_error)?;
    services.loop_runtime.wake();
    to_json(&RunStartOutcome::from(outcome))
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
                reason_code: Some(reason.code()),
            },
        }
    }
}

#[cfg(test)]
#[path = "runs_tests.rs"]
mod tests;
