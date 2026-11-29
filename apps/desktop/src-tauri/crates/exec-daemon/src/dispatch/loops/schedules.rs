//! Recurring Loop definition mutations.

use exec_domain::event_sink::{EventScope, EventSink};
use exec_domain::loops::schedule::{Schedule, ScheduleState};
use exec_domain::loops::settings::LoopSettings;
use exec_domain::reliability::ServiceError;
use exec_domain::store::loops::{mcp_grants::InitialLoopMcpGrant, SaveDefinition};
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
        .save_loop_definition_with_initial_grants(
            &SaveDefinition {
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
            },
            &args.initial_mcp_grants,
        )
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
        "Loop MCP grant input is not valid." => invalid_request("Choose valid MCP server grants."),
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
    #[serde(default)]
    initial_mcp_grants: Vec<InitialLoopMcpGrant>,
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
    fn loop_creation_persists_initial_grants_or_rolls_back_everything() {
        use crate::boot::boot_test_fixture;
        use crate::dispatch::RequestContext;
        use exec_domain::VerifiedPrincipal;
        use serde_json::json;

        let root = tempfile::tempdir().unwrap();
        let worktree = root.path().join("worktree");
        std::fs::create_dir(&worktree).unwrap();
        let daemon = boot_test_fixture(root.path()).unwrap();
        let store = &daemon.services.store;
        {
            let connection = store.lock_connection().unwrap();
            connection.execute_batch(
                "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u1','owner@example.test',1,1);",
            ).unwrap();
            connection.execute(
                "INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
                 VALUES('r1','u1','Workspace','local',?1,'main',1,1)",
                [worktree.to_str().unwrap()],
            ).unwrap();
            connection.execute(
                "INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
                 VALUES('t1','r1','u1','Project',1,1,1,'main',?1)",
                [worktree.to_str().unwrap()],
            ).unwrap();
        }
        let context = RequestContext {
            principal: VerifiedPrincipal {
                user_id: "u1".into(),
                organization_id: None,
                organization_role: None,
            },
            subscriber_id: "s1".into(),
            control: None,
        };
        let valid_grant = json!({
            "server_id": "docs",
            "transport": "http",
            "endpoint_or_command": "https://mcp.example.test/docs"
        });
        let mut create = json!({
            "action": "create",
            "repository_id": "r1",
            "name": "Review documentation",
            "goal": "Keep the docs current.",
            "schedule": {"times": ["09:00"], "weekdays": 31, "timezone": "UTC"},
            "time_limit_seconds": 3600,
            "initial_mcp_grants": [valid_grant.clone(),
                {"server_id": "invalid", "transport": "http", "endpoint_or_command": ""}
            ]
        });
        let err = super::dispatch(&daemon.services, &context, create.clone()).unwrap_err();
        assert_eq!(err.code, "invalid_request");
        for table in ["loops", "loop_mcp_grants"] {
            let count: i64 = store
                .lock_connection()
                .unwrap()
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                    row.get(0)
                })
                .unwrap();
            assert_eq!(count, 0);
        }
        assert!(!worktree.join(".exec/loops").exists());

        create["initial_mcp_grants"] = json!([valid_grant]);
        let saved = super::dispatch(&daemon.services, &context, create).unwrap();
        let loop_id = saved["id"].as_str().unwrap();
        let grants = store.active_loop_mcp_grants("u1", loop_id).unwrap();
        assert_eq!(grants.len(), 1);
        assert_eq!(grants[0].server_id, "docs");
        assert_eq!(grants[0].version, 1);
        assert!(store
            .active_loop_mcp_grants("u2", loop_id)
            .unwrap()
            .is_empty());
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
