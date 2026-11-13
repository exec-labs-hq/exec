//! Recurring Loop definition mutations.

use exec_domain::event_sink::{EventScope, EventSink};
use exec_domain::loops::schedule::{Schedule, ScheduleState};
use exec_domain::loops::settings::LoopSettings;
use exec_domain::reliability::ServiceError;
use exec_domain::store::loops::SaveDefinition;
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
        .save_loop_definition(&SaveDefinition {
            loop_id: &format!("loop_{}", uuid::Uuid::new_v4()),
            user_id: &context.principal.user_id,
            repository_id: Some(&args.repository_id),
            expected_version: None,
            name: &args.name,
            goal: &args.goal,
            schedule: args.schedule.as_ref(),
            state: ScheduleState::Enabled,
            time_limit_seconds: args.time_limit_seconds,
            settings: Some(&args.settings),
            plan_ref: Some(args.plan_ref.as_deref()),
            now_ms: services.now_ms(),
        })
        .map_err(schedule_error)?;
    services.loop_runtime.wake();
    services.events.publish(
        EventScope::Everyone,
        "exec://loops-changed",
        serde_json::Value::Null,
    );
    to_json(&schedule)
}

fn update(
    services: &Services,
    context: &RequestContext,
    args: UpdateScheduleArgs,
) -> Result<serde_json::Value, ServiceError> {
    let schedule = services
        .store
        .save_loop_definition(&SaveDefinition {
            loop_id: &args.loop_id,
            user_id: &context.principal.user_id,
            repository_id: None,
            expected_version: Some(args.expected_version),
            name: &args.name,
            goal: &args.goal,
            schedule: args.schedule.as_ref(),
            state: args.state,
            time_limit_seconds: args.time_limit_seconds,
            settings: args.settings.as_ref(),
            plan_ref: args.plan_ref.as_ref().map(|p| p.as_deref()),
            now_ms: services.now_ms(),
        })
        .map_err(schedule_error)?;
    services.loop_runtime.wake();
    services.events.publish(
        EventScope::Everyone,
        "exec://loops-changed",
        serde_json::Value::Null,
    );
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
        | "The selected plan is unavailable."
        | "Loop schedule duration is not valid."
        | "Schedule clock is invalid."
        | "Schedule has no future occurrence."
        | "schedule is not valid"
        | "schedule timezone is not recognized" => {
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
    schedule: Option<Schedule>,
    time_limit_seconds: i64,
    #[serde(default)]
    settings: LoopSettings,
    plan_ref: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct UpdateScheduleArgs {
    loop_id: String,
    expected_version: i64,
    name: String,
    goal: String,
    schedule: Option<Schedule>,
    state: ScheduleState,
    time_limit_seconds: i64,
    #[serde(default)]
    settings: Option<LoopSettings>,
    #[serde(default, deserialize_with = "plan_patch")]
    plan_ref: Option<Option<String>>,
}

fn plan_patch<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

#[cfg(test)]
mod tests {
    use super::LoopSetScheduleArgs;

    #[test]
    fn a_manual_definition_accepts_its_agent_choices_and_no_schedule() {
        assert!(serde_json::from_value::<LoopSetScheduleArgs>(serde_json::json!({
            "action":"create","repository_id":"repository-1","name":"CI","goal":"CI stays green",
            "schedule":null,"time_limit_seconds":7200,"plan_ref":null,
            "settings":{"harnessId":"codex","modelId":null,"effort":"high","planPolicy":"none","deleteWorkspaceOnAchieved":false}
        })).is_ok());
    }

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

    #[test]
    fn malformed_schedule_and_unknown_timezone_map_to_invalid_request() {
        assert_eq!(
            super::schedule_error("schedule is not valid".into()).code,
            "invalid_request"
        );
        assert_eq!(
            super::schedule_error("schedule timezone is not recognized".into()).code,
            "invalid_request"
        );
    }
}
