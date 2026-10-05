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
    let user_id = &context.principal.user_id;
    let now_ms = services.now_ms();
    let admitted = match (&args.resume_pursuit_id, &args.message) {
        (Some(pursuit_id), message) => services.store.resume_loop_pursuit(
            user_id,
            &args.loop_id,
            pursuit_id,
            message.as_deref(),
            &args.request_id,
            now_ms,
        ),
        (None, None) => {
            services
                .store
                .admit_manual_loop_run(user_id, &args.loop_id, &args.request_id, now_ms)
        }
        // An answer belongs to a pursuit that is waiting for it.
        (None, Some(_)) => return Err(invalid_request("That Run request is not valid.")),
    };
    let outcome = admitted.map_err(admission_error)?;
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
    /// Set to resume a paused pursuit instead of starting a new one.
    resume_pursuit_id: Option<String>,
    /// What the person typed when they resumed. Needs `resume_pursuit_id`.
    message: Option<String>,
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
