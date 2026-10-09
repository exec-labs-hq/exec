//! Document-scoped Harness Host stream operations.

use exec_domain::harness_host::runtime::operations::document;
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
        "document_harness_session_create" => {
            let args: CreateArgs = decode(payload)?;
            to_json(
                &services
                    .runtime
                    .block_on(document::document_harness_session_create(
                        runtime,
                        user_id,
                        args.thread_id,
                        args.harness_id,
                        args.model_id,
                    ))?,
            )
        }
        "document_harness_session_send" => {
            let args: SendArgs = decode(payload)?;
            to_json(
                &services
                    .runtime
                    .block_on(document::document_harness_session_send(
                        runtime,
                        user_id,
                        args.thread_id,
                        args.session_id,
                        args.text,
                        args.effort,
                    ))?,
            )
        }
        "document_harness_session_respond" => {
            let args: RespondArgs = decode(payload)?;
            to_json(&services.runtime.block_on(
                exec_domain::harness_host::runtime::respond_document_session(
                    runtime,
                    user_id,
                    &args.thread_id,
                    &args.session_id,
                    args.native_request_id,
                    args.response,
                ),
            )?)
        }
        "document_harness_session_close" => {
            let args: CloseArgs = decode(payload)?;
            to_json(
                &services
                    .runtime
                    .block_on(document::document_harness_session_close(
                        runtime,
                        user_id,
                        args.thread_id,
                        args.session_id,
                    ))?,
            )
        }
        other => Err(unsupported(other)),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct CreateArgs {
    thread_id: String,
    harness_id: String,
    model_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct SendArgs {
    thread_id: String,
    session_id: String,
    text: String,
    effort: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct RespondArgs {
    thread_id: String,
    session_id: String,
    native_request_id: String,
    response: serde_json::Value,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct CloseArgs {
    thread_id: String,
    session_id: String,
}
