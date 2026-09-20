//! Owner-scoped Goal mutations.

use exec_domain::goal::GoalSlug;
use exec_domain::reliability::ServiceError;
use exec_domain::store::goals::{CreateGoal, GoalOrigin, GoalPatch, GoalPriority};
use serde::Deserialize;

use super::support::{invalid_request, mutation_error, repository_unavailable};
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
        "goal_create" => create(services, context, decode(payload)?),
        "goal_update" => update(services, context, decode(payload)?),
        "goal_archive" => archive(services, context, decode(payload)?),
        "goal_attach_plan" => attach_plan(services, context, decode(payload)?),
        other => Err(unsupported(other)),
    }
}

fn create(
    services: &Services,
    context: &RequestContext,
    args: GoalCreateArgs,
) -> Result<serde_json::Value, ServiceError> {
    let slug =
        GoalSlug::parse(&args.slug).map_err(|_| invalid_request("That Goal slug is not valid."))?;
    let goal = services
        .store
        .create_goal_with_artifacts(&CreateGoal {
            id: &format!("goal_{}", uuid::Uuid::new_v4()),
            user_id: &context.principal.user_id,
            organization_id: context
                .principal
                .organization_id
                .as_deref()
                .unwrap_or_default(),
            repository_id: &args.repository_id,
            slug: &slug,
            title: &args.title,
            objective: &args.objective,
            origin: args.origin,
            now_ms: services.now_ms(),
        })
        .map_err(|error| {
            if error == "Repository is unavailable." {
                repository_unavailable()
            } else {
                mutation_error(error)
            }
        })?;
    to_json(&goal)
}

fn update(
    services: &Services,
    context: &RequestContext,
    args: GoalUpdateArgs,
) -> Result<serde_json::Value, ServiceError> {
    let patch = GoalPatch {
        title: args.title.as_deref(),
        objective: args.objective.as_deref(),
        priority: args.priority,
    };
    let goal = services
        .store
        .update_goal(
            &context.principal.user_id,
            &args.goal_id,
            args.expected_version,
            &patch,
            services.now_ms(),
        )
        .map_err(mutation_error)?;
    to_json(&goal)
}

fn archive(
    services: &Services,
    context: &RequestContext,
    args: GoalArchiveArgs,
) -> Result<serde_json::Value, ServiceError> {
    let goal = services
        .store
        .archive_goal(
            &context.principal.user_id,
            &args.goal_id,
            args.expected_version,
            services.now_ms(),
        )
        .map_err(mutation_error)?;
    to_json(&goal)
}

fn attach_plan(
    services: &Services,
    context: &RequestContext,
    args: GoalAttachPlanArgs,
) -> Result<serde_json::Value, ServiceError> {
    let goal = services
        .store
        .attach_goal_plan(
            &context.principal.user_id,
            &args.goal_id,
            args.expected_version,
            &args.plan_id,
            services.now_ms(),
        )
        .map_err(mutation_error)?;
    to_json(&goal)
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct GoalCreateArgs {
    repository_id: String,
    slug: String,
    title: String,
    objective: String,
    origin: GoalOrigin,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct GoalUpdateArgs {
    goal_id: String,
    expected_version: i64,
    title: Option<String>,
    objective: Option<String>,
    priority: Option<GoalPriority>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct GoalArchiveArgs {
    goal_id: String,
    expected_version: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct GoalAttachPlanArgs {
    goal_id: String,
    plan_id: String,
    expected_version: i64,
}

#[cfg(test)]
mod tests {
    use serde::de::DeserializeOwned;

    use super::{GoalArchiveArgs, GoalAttachPlanArgs, GoalCreateArgs, GoalUpdateArgs};

    fn rejects_unknown<T: DeserializeOwned>(value: serde_json::Value) {
        assert!(serde_json::from_value::<T>(value).is_err());
    }

    #[test]
    fn mutation_requests_are_strict_and_cannot_set_a_lane() {
        assert!(serde_json::from_value::<GoalCreateArgs>(serde_json::json!({
            "repository_id": "repo-1",
            "slug": "reduce-failures",
            "title": "Reduce failures",
            "objective": "Make the suite reliable.",
            "origin": "plan"
        }))
        .is_ok());
        rejects_unknown::<GoalCreateArgs>(serde_json::json!({
            "repository_id": "repo-1", "slug": "goal", "title": "Goal",
            "objective": "", "origin": "chat", "lane": "done"
        }));
        rejects_unknown::<GoalUpdateArgs>(serde_json::json!({
            "goal_id": "goal-1", "expected_version": 1, "unknown": true
        }));
        rejects_unknown::<GoalArchiveArgs>(serde_json::json!({
            "goal_id": "goal-1", "expected_version": 1, "force": true
        }));
        rejects_unknown::<GoalAttachPlanArgs>(serde_json::json!({
            "goal_id": "goal-1", "plan_id": "plan-1", "expected_version": 1,
            "organization_id": "not-accepted"
        }));
    }
}
