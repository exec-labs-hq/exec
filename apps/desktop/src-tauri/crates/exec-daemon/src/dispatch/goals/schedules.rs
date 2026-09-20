//! Recurring Goal definition mutations.

use exec_domain::goal::schedule::{Schedule, ScheduleState};
use exec_domain::reliability::ServiceError;
use exec_domain::store::goals::CreateScheduledGoal;
use serde::Deserialize;

use super::support::{goal_unavailable, invalid_request, repository_unavailable, storage_error};
use crate::dispatch::support::{decode, to_json};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match decode(payload)? {
        GoalSetScheduleArgs::Create(args) => create(services, context, args),
        GoalSetScheduleArgs::Update(args) => update(services, context, args),
    }
}

fn create(
    services: &Services,
    context: &RequestContext,
    args: CreateScheduleArgs,
) -> Result<serde_json::Value, ServiceError> {
    let schedule = services
        .store
        .create_scheduled_goal_with_artifacts(&CreateScheduledGoal {
            id: &format!("goal_{}", uuid::Uuid::new_v4()),
            user_id: &context.principal.user_id,
            organization_id: context
                .principal
                .organization_id
                .as_deref()
                .unwrap_or_default(),
            repository_id: &args.repository_id,
            title: &args.title,
            objective: &args.objective,
            schedule: &args.schedule,
            max_run_seconds: args.max_run_seconds,
            state: ScheduleState::Enabled,
            now_ms: services.now_ms(),
        })
        .map_err(schedule_error)?;
    services.loop_runtime.wake();
    to_json(&schedule)
}

fn update(
    services: &Services,
    context: &RequestContext,
    args: UpdateScheduleArgs,
) -> Result<serde_json::Value, ServiceError> {
    let schedule = services
        .store
        .update_scheduled_goal_definition(
            &context.principal.user_id,
            &args.goal_id,
            args.expected_version,
            &args.title,
            &args.objective,
            &args.schedule,
            args.state,
            args.max_run_seconds,
            services.now_ms(),
        )
        .map_err(schedule_error)?;
    services.loop_runtime.wake();
    to_json(&schedule)
}

fn schedule_error(error: String) -> ServiceError {
    match error.as_str() {
        "Repository is unavailable." => repository_unavailable(),
        "Goal is unavailable." => goal_unavailable(),
        "This Goal changed since you loaded it. Reload and try again." => ServiceError::new(
            "goal_version_conflict",
            "This Goal changed since you loaded it. Reload and try again.",
            true,
        ),
        "Goal schedule input is not valid."
        | "Goal schedule duration is not valid."
        | "Schedule clock is invalid."
        | "Schedule has no future occurrence." => {
            invalid_request("That Goal schedule is not valid.")
        }
        _ => storage_error(error),
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum GoalSetScheduleArgs {
    Create(CreateScheduleArgs),
    Update(UpdateScheduleArgs),
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct CreateScheduleArgs {
    repository_id: String,
    title: String,
    objective: String,
    schedule: Schedule,
    max_run_seconds: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct UpdateScheduleArgs {
    goal_id: String,
    expected_version: i64,
    title: String,
    objective: String,
    schedule: Schedule,
    state: ScheduleState,
    max_run_seconds: i64,
}

#[cfg(test)]
mod tests {
    use super::GoalSetScheduleArgs;

    #[test]
    fn schedule_requests_are_strict_and_never_accept_a_lane() {
        assert!(
            serde_json::from_value::<GoalSetScheduleArgs>(serde_json::json!({
                "action": "create",
                "repository_id": "repository-1",
                "title": "Reliability sweep",
                "objective": "Inspect the service.",
                "schedule": { "localTime": "09:30", "weekdays": 31, "timezone": "UTC" },
                "max_run_seconds": 3600
            }))
            .is_ok()
        );
        assert!(
            serde_json::from_value::<GoalSetScheduleArgs>(serde_json::json!({
                "action": "update",
                "goal_id": "goal-1",
                "expected_version": 2,
                "title": "Reliability sweep",
                "objective": "Inspect the service.",
                "schedule": { "localTime": "09:30", "weekdays": 31, "timezone": "UTC" },
                "state": "enabled",
                "max_run_seconds": 3600,
                "lane": "done"
            }))
            .is_err()
        );
    }
}
