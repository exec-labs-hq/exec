//! Owner-scoped Goal and Run reads.

use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::support::{goal_unavailable, invalid_request, repository_unavailable, storage_error};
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
        "goal_board_list" => board(services, context, decode(payload)?),
        "goal_get" => goal(services, context, decode(payload)?),
        "run_get" => run(services, context, decode(payload)?),
        "run_list" => runs(services, context, decode(payload)?),
        other => Err(unsupported(other)),
    }
}

fn board(
    services: &Services,
    context: &RequestContext,
    args: GoalBoardArgs,
) -> Result<serde_json::Value, ServiceError> {
    let page = services
        .store
        .goal_board_page(
            &context.principal.user_id,
            &args.repository_id,
            args.cursor.as_deref(),
            args.limit.unwrap_or(50),
        )
        .map_err(|error| match error.as_str() {
            "Repository is unavailable." => repository_unavailable(),
            "Goal cursor is malformed" => invalid_request("That page cursor is invalid."),
            _ => storage_error(error),
        })?;
    to_json(&page)
}

fn goal(
    services: &Services,
    context: &RequestContext,
    args: GoalGetArgs,
) -> Result<serde_json::Value, ServiceError> {
    let detail = services
        .store
        .goal_detail(
            &context.principal.user_id,
            &args.goal_id,
            args.run_cursor.as_deref(),
            args.run_limit.unwrap_or(50),
        )
        .map_err(|error| match error.as_str() {
            "Run cursor is malformed" => invalid_request("That page cursor is invalid."),
            _ => storage_error(error),
        })?
        .ok_or_else(goal_unavailable)?;
    to_json(&detail)
}

fn run(
    services: &Services,
    context: &RequestContext,
    args: RunGetArgs,
) -> Result<serde_json::Value, ServiceError> {
    let run = services
        .store
        .run(&context.principal.user_id, &args.run_id)
        .map_err(storage_error)?
        .ok_or_else(super::support::run_unavailable)?;
    to_json(&run)
}

fn runs(
    services: &Services,
    context: &RequestContext,
    args: RunListArgs,
) -> Result<serde_json::Value, ServiceError> {
    let page = services
        .store
        .goal_runs_page(
            &context.principal.user_id,
            &args.goal_id,
            args.cursor.as_deref(),
            args.limit.unwrap_or(50),
        )
        .map_err(|error| match error.as_str() {
            "Goal is unavailable." => goal_unavailable(),
            "Run cursor is malformed" => invalid_request("That page cursor is invalid."),
            _ => storage_error(error),
        })?;
    to_json(&page)
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct GoalBoardArgs {
    repository_id: String,
    cursor: Option<String>,
    limit: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct GoalGetArgs {
    goal_id: String,
    run_cursor: Option<String>,
    run_limit: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct RunGetArgs {
    run_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct RunListArgs {
    goal_id: String,
    cursor: Option<String>,
    limit: Option<i64>,
}

#[cfg(test)]
mod tests {
    use serde::de::DeserializeOwned;

    use super::{GoalBoardArgs, GoalGetArgs, RunGetArgs, RunListArgs};

    fn rejects_unknown<T: DeserializeOwned>(value: serde_json::Value) {
        assert!(serde_json::from_value::<T>(value).is_err());
    }

    #[test]
    fn read_requests_are_strict_snake_case() {
        assert!(serde_json::from_value::<GoalBoardArgs>(serde_json::json!({
            "repository_id": "repo-1", "cursor": null, "limit": 20
        }))
        .is_ok());
        rejects_unknown::<GoalBoardArgs>(serde_json::json!({
            "repository_id": "repo-1", "lane": "done"
        }));
        rejects_unknown::<GoalGetArgs>(serde_json::json!({
            "goal_id": "goal-1", "run_cursor": null, "lane": "done"
        }));
        rejects_unknown::<RunGetArgs>(serde_json::json!({
            "run_id": "run-1", "path": "/tmp/not-accepted"
        }));
        rejects_unknown::<RunListArgs>(serde_json::json!({
            "goal_id": "goal-1", "unexpected": true
        }));
    }
}
