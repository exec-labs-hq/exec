//! Owner-scoped Loop and Run reads.

use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::support::{invalid_request, loop_unavailable, storage_error};
use crate::dispatch::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "loop_get" => get(services, context, decode(payload)?),
        "loop_run_list" => runs(services, context, decode(payload)?),
        other => Err(unsupported(other)),
    }
}

fn get(
    services: &Services,
    context: &RequestContext,
    args: LoopGetArgs,
) -> Result<serde_json::Value, ServiceError> {
    let detail = services
        .store
        .loop_detail(
            &context.principal.user_id,
            &args.loop_id,
            args.run_cursor.as_deref(),
            args.run_limit.unwrap_or(50),
        )
        .map_err(|error| match error.as_str() {
            "Run cursor is malformed" => invalid_request("That page cursor is invalid."),
            _ => storage_error(error),
        })?
        .ok_or_else(loop_unavailable)?;
    to_json(&detail)
}

fn runs(
    services: &Services,
    context: &RequestContext,
    args: RunListArgs,
) -> Result<serde_json::Value, ServiceError> {
    let page = services
        .store
        .loop_runs_page(
            &context.principal.user_id,
            &args.loop_id,
            args.cursor.as_deref(),
            args.limit.unwrap_or(50),
        )
        .map_err(|error| match error.as_str() {
            "Loop is unavailable." => loop_unavailable(),
            "Run cursor is malformed" => invalid_request("That page cursor is invalid."),
            _ => storage_error(error),
        })?;
    to_json(&page)
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct LoopGetArgs {
    loop_id: String,
    run_cursor: Option<String>,
    run_limit: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct RunListArgs {
    loop_id: String,
    cursor: Option<String>,
    limit: Option<i64>,
}

#[cfg(test)]
mod tests {
    use serde::de::DeserializeOwned;

    use super::{LoopGetArgs, RunListArgs};

    fn rejects_unknown<T: DeserializeOwned>(value: serde_json::Value) {
        assert!(serde_json::from_value::<T>(value).is_err());
    }

    #[test]
    fn read_requests_are_strict_snake_case() {
        assert!(serde_json::from_value::<LoopGetArgs>(serde_json::json!({
            "loop_id": "loop-1", "run_cursor": null, "run_limit": 20
        }))
        .is_ok());
        rejects_unknown::<LoopGetArgs>(serde_json::json!({
            "loop_id": "loop-1", "run_cursor": null, "lane": "done"
        }));
        rejects_unknown::<RunListArgs>(serde_json::json!({
            "loop_id": "loop-1", "unexpected": true
        }));
    }
}
