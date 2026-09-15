//! Owner-scoped operation status and cancellation.

use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    matches!(name, "get_operation" | "cancel_operation")
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: OperationArgs = decode(payload)?;
    match name {
        "get_operation" => to_json(
            &services
                .operations
                .get(&context.principal.user_id, &args.operation_id)?,
        ),
        "cancel_operation" => to_json(&services.operations.cancel(
            &context.principal.user_id,
            &args.operation_id,
            &context.subscriber_id,
        )?),
        other => Err(unsupported(other)),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct OperationArgs {
    operation_id: String,
}
