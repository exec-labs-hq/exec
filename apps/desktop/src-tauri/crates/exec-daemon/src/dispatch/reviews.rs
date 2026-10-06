//! Review report reads. Arguments are strict, the plan folder is validated
//! here before any store call, and no result carries a path.

use exec_domain::exec::plan::parse_folder_name;
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::artifact_errors::{artifact_error, invalid_request};
use crate::dispatch::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn supports(name: &str) -> bool {
    matches!(name, "review_plan_list" | "review_workspace_list")
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "review_workspace_list" => workspace(services, context, decode(payload)?),
        "review_plan_list" => plan(services, context, decode(payload)?),
        other => Err(unsupported(other)),
    }
}

fn workspace(
    services: &Services,
    context: &RequestContext,
    args: WorkspaceArgs,
) -> Result<serde_json::Value, ServiceError> {
    let reviews = services
        .store
        .workspace_reviews(
            &context.principal.user_id,
            &args.repository_id,
            &args.thread_id,
        )
        .map_err(artifact_error)?;
    to_json(&reviews)
}

fn plan(
    services: &Services,
    context: &RequestContext,
    args: PlanArgs,
) -> Result<serde_json::Value, ServiceError> {
    parse_folder_name(&args.folder)
        .map_err(|_| invalid_request("That plan folder name is invalid."))?;
    let reviews = services
        .store
        .plan_reviews(
            &context.principal.user_id,
            &args.repository_id,
            &args.folder,
        )
        .map_err(artifact_error)?;
    to_json(&reviews)
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct WorkspaceArgs {
    repository_id: String,
    thread_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct PlanArgs {
    repository_id: String,
    folder: String,
}

#[cfg(test)]
#[path = "reviews/reviews_tests.rs"]
mod tests;
