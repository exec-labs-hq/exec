//! Recurring Loop definition mutations.

use exec_domain::loops::schedule::{Schedule, ScheduleState};
use exec_domain::loops::settings::LoopSettings;
use exec_domain::reliability::ServiceError;
use exec_domain::store::loops::CreateLoop;
use serde::Deserialize;

use super::support::{invalid_request, loop_unavailable, repository_unavailable, storage_error};
use crate::dispatch::support::{decode, to_json};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match decode(payload)? {
        LoopSetScheduleArgs::Create(args) => create(services, context, args),
        LoopSetScheduleArgs::Update(args) => update(services, context, args),
    }
}

fn create(
    services: &Services,
    context: &RequestContext,
    args: CreateScheduleArgs,
) -> Result<serde_json::Value, ServiceError> {
    let schedule = services
        .store
        .create_loop_with_artifacts(&CreateLoop {
            id: &format!("loop_{}", uuid::Uuid::new_v4()),
            user_id: &context.principal.user_id,
            organization_id: context
                .principal
                .organization_id
                .as_deref()
                .unwrap_or_default(),
            repository_id: &args.repository_id,
            name: &args.name,
            goal: &args.goal,
            schedule: &args.schedule,
            time_limit_seconds: args.time_limit_seconds,
            state: ScheduleState::Enabled,
            settings: args.settings,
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
        .update_loop_definition(
            &context.principal.user_id,
            &args.loop_id,
            args.expected_version,
            &args.name,
            &args.goal,
            &args.schedule,
            args.state,
            args.time_limit_seconds,
            &args.settings,
            services.now_ms(),
        )
        .map_err(schedule_error)?;
    services.loop_runtime.wake();
    to_json(&schedule)
}

fn schedule_error(error: String) -> ServiceError {
    match error.as_str() {
        "Repository is unavailable." => repository_unavailable(),
        "Loop is unavailable." => loop_unavailable(),
        "This Loop changed since you loaded it. Reload and try again." => ServiceError::new(
            "loop_version_conflict",
            "This Loop changed since you loaded it. Reload and try again.",
            true,
        ),
        "Loop schedule input is not valid."
        | "Loop settings are not valid."
        | "Loop schedule duration is not valid."
        | "Schedule clock is invalid."
        | "Schedule has no future occurrence." => {
            invalid_request("That Loop schedule is not valid.")
        }
        _ => storage_error(error),
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum LoopSetScheduleArgs {
    Create(CreateScheduleArgs),
    Update(UpdateScheduleArgs),
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct CreateScheduleArgs {
    repository_id: String,
    name: String,
    goal: String,
    schedule: Schedule,
    time_limit_seconds: i64,
    #[serde(default)]
    settings: LoopSettings,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct UpdateScheduleArgs {
    loop_id: String,
    expected_version: i64,
    name: String,
    goal: String,
    schedule: Schedule,
    state: ScheduleState,
    time_limit_seconds: i64,
    #[serde(default)]
    settings: LoopSettings,
}

#[cfg(test)]
mod tests {
    use super::LoopSetScheduleArgs;

    #[test]
    fn schedule_requests_are_strict_and_never_accept_a_lane() {
        assert!(
            serde_json::from_value::<LoopSetScheduleArgs>(serde_json::json!({
                "action": "create",
                "repository_id": "repository-1",
                "name": "Reliability sweep",
                "goal": "Inspect the service.",
                "schedule": { "times": ["09:30"], "weekdays": 31, "timezone": "UTC" },
                "time_limit_seconds": 3600
            }))
            .is_ok()
        );
        assert!(
            serde_json::from_value::<LoopSetScheduleArgs>(serde_json::json!({
                "action": "update",
                "loop_id": "loop-1",
                "expected_version": 2,
                "name": "Reliability sweep",
                "goal": "Inspect the service.",
                "schedule": { "times": ["09:30"], "weekdays": 31, "timezone": "UTC" },
                "state": "enabled",
                "time_limit_seconds": 3600,
                "lane": "done"
            }))
            .is_err()
        );
    }
}
