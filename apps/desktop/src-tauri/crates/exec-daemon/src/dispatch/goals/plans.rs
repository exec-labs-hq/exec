//! Plan Board reads. Arguments are strict and names are validated here, before
//! any store call can build a path from them. No result carries a path.

use exec_domain::exec::plan::{parse_file_name, parse_folder_name};
use exec_domain::reliability::ServiceError;
use exec_domain::store::checkouts::ArtifactQueryError;
use serde::Deserialize;

use super::support::{invalid_request, repository_unavailable, storage_error};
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
        .map_err(plan_error)?;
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
        .map_err(plan_error)?;
    to_json(&PlanFileResult { text })
}

/// Plan Board and review query failures as stable codes.
pub(super) fn plan_error(error: ArtifactQueryError) -> ServiceError {
    match error {
        ArtifactQueryError::RepositoryUnavailable => repository_unavailable(),
        ArtifactQueryError::InvalidArgument => invalid_request("That plan request is invalid."),
        ArtifactQueryError::FileUnavailable => ServiceError::new(
            "plan_file_unavailable",
            "That plan file is unavailable.",
            false,
        ),
        ArtifactQueryError::WorkspaceUnavailable => ServiceError::new(
            "workspace_unavailable",
            "That workspace is unavailable.",
            false,
        ),
        ArtifactQueryError::Storage(detail) => storage_error(detail),
    }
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
#[path = "plans_tests.rs"]
mod tests;
