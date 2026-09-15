use exec_domain::harness_host::runtime::operations;
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::super::support::{decode, to_json};
use crate::services::Services;

pub(super) fn inventory(
    services: &Services,
    user_id: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: InventoryArgs = decode(payload)?;
    to_json(
        &services
            .runtime
            .block_on(operations::discovery::harness_inventory(
                services.harness.clone(),
                user_id,
                args.harness_id,
            ))?,
    )
}

pub(super) fn models(
    services: &Services,
    user_id: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: ModelsArgs = decode(payload)?;
    to_json(
        &services
            .runtime
            .block_on(operations::discovery::harness_models(
                services.harness.clone(),
                services.tasks.clone(),
                user_id,
                args.thread_id,
                args.harness_id,
            ))?,
    )
}

pub(super) fn plan_models(
    services: &Services,
    user_id: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: PlanModelsArgs = decode(payload)?;
    to_json(
        &services
            .runtime
            .block_on(operations::discovery::plan_harness_models(
                services.harness.clone(),
                user_id,
                args.plan_id,
                args.repository_id,
                args.harness_id,
            ))?,
    )
}

pub(super) fn transcript_integrity(
    services: &Services,
    user_id: String,
) -> Result<serde_json::Value, ServiceError> {
    to_json(
        &services
            .runtime
            .block_on(operations::diagnostics::harness_transcript_integrity(
                services.harness.clone(),
                user_id,
            ))?,
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct InventoryArgs {
    harness_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ModelsArgs {
    thread_id: String,
    harness_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct PlanModelsArgs {
    plan_id: String,
    repository_id: String,
    harness_id: String,
}
