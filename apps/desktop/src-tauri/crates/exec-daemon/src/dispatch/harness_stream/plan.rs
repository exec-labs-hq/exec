//! Plan-scoped Harness Host stream operations.

use exec_domain::harness_host::runtime::operations::plan;
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::super::support::{decode, to_json, unsupported};
use crate::services::Services;

pub(super) fn dispatch(
    services: &Services,
    user_id: String,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let runtime = services.harness.clone();
    match name {
        "plan_harness_session_create" => {
            let args: CreateArgs = decode(payload)?;
            to_json(
                &services
                    .runtime
                    .block_on(plan::plan_harness_session_create(
                        runtime,
                        user_id,
                        args.plan_id,
                        args.repository_id,
                        args.harness_id,
                        args.model_id,
                    ))?,
            )
        }
        "plan_harness_session_send" => {
            let args: SendArgs = decode(payload)?;
            to_json(&services.runtime.block_on(plan::plan_harness_session_send(
                runtime,
                user_id,
                args.plan_id,
                args.session_id,
                args.text,
            ))?)
        }
        "plan_harness_session_interrupt" => {
            let args: SessionArgs = decode(payload)?;
            to_json(
                &services
                    .runtime
                    .block_on(plan::plan_harness_session_interrupt(
                        runtime,
                        user_id,
                        args.plan_id,
                        args.session_id,
                    ))?,
            )
        }
        "plan_harness_session_close" => {
            let args: SessionArgs = decode(payload)?;
            to_json(&services.runtime.block_on(plan::plan_harness_session_close(
                runtime,
                user_id,
                args.plan_id,
                args.session_id,
            ))?)
        }
        other => Err(unsupported(other)),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct CreateArgs {
    plan_id: String,
    repository_id: String,
    harness_id: String,
    model_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct SendArgs {
    plan_id: String,
    session_id: String,
    text: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct SessionArgs {
    plan_id: String,
    session_id: String,
}
