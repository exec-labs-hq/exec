//! Typed Goal projection calls.

use serde::Serialize;

use crate::reliability::ServiceError;

use super::{send, CloudGateway, Request};
use goals_types::GoalPageEnvelope;

#[path = "goals_types.rs"]
mod goals_types;

pub use goals_types::{
    CloudGoal, CloudGoalPlan, CloudGoalRun, CloudGoalSchedule, GoalListRequest, GoalOrigin,
    GoalPriority, GoalRunOutcome, GoalRunPhase, GoalRunTrigger, GoalScheduleState,
};

const MAX_IDENTIFIER_BYTES: usize = 128;
const MAX_CURSOR_BYTES: usize = 512;
const MAX_PAGE_SIZE: u32 = 100;

fn invalid_request() -> ServiceError {
    ServiceError::new(
        "invalid_request",
        "That Goal update could not be completed.",
        false,
    )
}

fn validate_organization_id(value: &str) -> Result<&str, ServiceError> {
    let valid = value.len() <= MAX_IDENTIFIER_BYTES
        && value.starts_with("org_")
        && value.len() > 4
        && value[4..]
            .chars()
            .all(|character| character.is_ascii_alphanumeric());
    valid.then_some(value).ok_or_else(invalid_request)
}

fn identifier(value: &str) -> Result<&str, ServiceError> {
    let valid = !value.is_empty()
        && value.len() <= MAX_IDENTIFIER_BYTES
        && value.chars().all(|character| {
            character.is_ascii_alphanumeric() || character == '_' || character == '-'
        });
    valid.then_some(value).ok_or_else(invalid_request)
}

fn cloud_repository_id(value: &str) -> Result<&str, ServiceError> {
    let valid = value.starts_with("repo_")
        && value.len() > 5
        && value.len() <= MAX_IDENTIFIER_BYTES
        && value.chars().all(|character| {
            character.is_ascii_alphanumeric() || character == '_' || character == '-'
        });
    valid.then_some(value).ok_or_else(invalid_request)
}

/// One page from the organization-scoped Goal projection.
#[derive(Debug, Clone, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalPage {
    pub goals: Vec<CloudGoal>,
    pub next_cursor: Option<String>,
}

/// List the team-visible Goal projection with one bounded cloud page.
pub async fn list_goals(
    gateway: &dyn CloudGateway,
    organization_id: &str,
    request: GoalListRequest,
) -> Result<GoalPage, ServiceError> {
    let organization_id = validate_organization_id(organization_id)?;
    let mut query = Vec::with_capacity(3);
    if let Some(repository_id) = request.cloud_repository_id {
        query.push(("project", cloud_repository_id(&repository_id)?.to_owned()));
    }
    if let Some(cursor) = request.cursor {
        if cursor.len() > MAX_CURSOR_BYTES {
            return Err(invalid_request());
        }
        if !cursor.is_empty() {
            query.push(("cursor", cursor));
        }
    }
    if let Some(limit) = request.limit {
        query.push(("limit", limit.clamp(1, MAX_PAGE_SIZE).to_string()));
    }

    let envelope: GoalPageEnvelope = send(
        gateway,
        Request::get(&["v1", "organizations", organization_id, "goals"]).with_query(&query),
    )
    .await?;
    if envelope
        .goals
        .iter()
        .any(|goal| goal.organization_id != organization_id)
    {
        return Err(ServiceError::new(
            "cloud_response_invalid",
            "Couldn't load your workspace. Try again.",
            true,
        ));
    }
    Ok(GoalPage {
        goals: envelope.goals,
        next_cursor: envelope.next_cursor,
    })
}

/// Publish a complete Goal projection. Repeating the same version is harmless.
pub async fn publish_goal(
    gateway: &dyn CloudGateway,
    organization_id: &str,
    goal_id: &str,
    payload: serde_json::Value,
) -> Result<(), ServiceError> {
    let organization_id = validate_organization_id(organization_id)?;
    let goal_id = identifier(goal_id)?;
    let _: serde_json::Value = send(
        gateway,
        Request::put(
            &["v1", "organizations", organization_id, "goals", goal_id],
            payload,
        )?,
    )
    .await?;
    Ok(())
}

/// Publish a redacted Run summary for one Goal. The payload has no local paths,
/// threads, worker state, or journal content.
pub async fn publish_run(
    gateway: &dyn CloudGateway,
    organization_id: &str,
    goal_id: &str,
    run_id: &str,
    payload: serde_json::Value,
) -> Result<(), ServiceError> {
    let organization_id = validate_organization_id(organization_id)?;
    let goal_id = identifier(goal_id)?;
    let run_id = identifier(run_id)?;
    let _: serde_json::Value = send(
        gateway,
        Request::put(
            &[
                "v1",
                "organizations",
                organization_id,
                "goals",
                goal_id,
                "runs",
                run_id,
            ],
            payload,
        )?,
    )
    .await?;
    Ok(())
}

#[cfg(test)]
#[path = "goals_tests.rs"]
mod tests;
