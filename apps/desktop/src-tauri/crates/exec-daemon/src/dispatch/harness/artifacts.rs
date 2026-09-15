use exec_domain::harness_host::runtime::operations;
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::super::support::{decode, to_json};
use crate::services::Services;

pub(super) fn read_range(
    services: &Services,
    user_id: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let args: Args = decode(payload)?;
    to_json(
        &services
            .runtime
            .block_on(operations::artifacts::harness_artifact_read_range(
                services.harness.clone(),
                user_id,
                args.artifact_id,
                args.offset,
                args.length,
            ))?,
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct Args {
    artifact_id: String,
    offset: u64,
    length: u64,
}
