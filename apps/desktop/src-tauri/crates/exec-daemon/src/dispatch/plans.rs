//! Plan Board reads. Arguments are strict and names are validated here, before
//! any store call can build a path from them. No result carries a path.

use exec_domain::exec::plan::{parse_file_name, parse_folder_name};
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::artifact_errors::{artifact_error, invalid_request};
use crate::dispatch::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    matches!(name, "plan_board_list" | "plan_file_read")
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "plan_board_list" => board(services, context, decode(payload)?),
        "plan_file_read" => file(services, context, decode(payload)?),
        other => Err(unsupported(other)),
    }
}

fn board(
    services: &Services,
    context: &RequestContext,
    args: PlanBoardArgs,
) -> Result<serde_json::Value, ServiceError> {
    let board = services
        .store
        .plan_board(&context.principal.user_id, &args.repository_id)
        .map_err(artifact_error)?;
    to_json(&board)
}

fn file(
    services: &Services,
    context: &RequestContext,
    args: PlanFileArgs,
) -> Result<serde_json::Value, ServiceError> {
    parse_folder_name(&args.folder)
        .map_err(|_| invalid_request("That plan folder name is invalid."))?;
    parse_file_name(&args.file).map_err(|_| invalid_request("That plan file name is invalid."))?;
    let text = services
        .store
        .plan_file(
            &context.principal.user_id,
            &args.repository_id,
            &args.folder,
            &args.file,
        )
        .map_err(artifact_error)?;
    to_json(&PlanFileResult { text })
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct PlanBoardArgs {
    repository_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct PlanFileArgs {
    repository_id: String,
    folder: String,
    file: String,
}

#[derive(serde::Serialize)]
struct PlanFileResult {
    text: String,
}

#[cfg(test)]
#[path = "plans/plans_e2e_tests.rs"]
mod e2e_tests;
#[cfg(test)]
#[path = "plans/plans_tests.rs"]
mod tests;
