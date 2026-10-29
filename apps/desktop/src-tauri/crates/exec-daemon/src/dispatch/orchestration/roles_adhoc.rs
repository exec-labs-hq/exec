//! Save an ad-hoc worker as an organization role and raise a Run's item budget.

use exec_domain::cloud_api::orchestration::{self as cloud, RoleCandidateInput, RoleInput};
use exec_domain::orchestration::events::notify_changed_with_sink;
use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::support::{active_org, store_error};
use crate::dispatch::RequestContext;
use crate::services::Services;

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "orchestration_save_adhoc_as_role" => {
            save_adhoc_as_role(services, context, decode(payload)?)
        }
        "orchestration_raise_run_budget" => raise_run_budget(services, context, decode(payload)?),
        other => Err(super::super::support::unsupported(other)),
    }
}

fn save_adhoc_as_role(
    services: &Services,
    context: &RequestContext,
    args: SaveAdhocRoleArgs,
) -> Result<serde_json::Value, ServiceError> {
    let organization_id = active_org(&context.principal)?;
    let default_req_id = format!("save_{}", Uuid::new_v4().simple());
    let now_ms = services.now_ms();
    let target = services
        .store
        .prepare_adhoc_role_save(
            &context.principal.user_id,
            &args.worker_id,
            &default_req_id,
            now_ms,
        )
        .map_err(store_error)?
        .ok_or_else(|| ServiceError::new("not_found", "That worker could not be found.", false))?;
    if target.role_source != "adhoc" {
        return Err(ServiceError::new(
            "invalid_request",
            "Only an on-the-fly worker can be saved as a reusable role.",
            false,
        ));
    }
    let name = args
        .name
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(&target.snapshot.name)
        .to_string();
    let input = RoleInput {
        id: None,
        name,
        summary: args.summary.unwrap_or(target.snapshot.summary),
        instructions: args.instructions.unwrap_or(target.snapshot.instructions),
        mutation_capability: target.snapshot.mutation.as_str().to_string(),
        planner_capability: target.snapshot.planner,
        can_delegate: target.snapshot.can_delegate,
        skill_id: None,
        client_request_id: Some(target.request_id),
        candidates: target
            .snapshot
            .candidates
            .into_iter()
            .map(|candidate| RoleCandidateInput {
                interface_mode: candidate.mode,
                harness_id: candidate.agent,
                model_id: candidate.model,
                model_effort: candidate.effort,
            })
            .collect(),
    };
    let saved = services.runtime.block_on(cloud::save_role(
        services.cloud.as_ref(),
        organization_id,
        input,
    ))?;
    services
        .store
        .record_adhoc_saved_role(
            &context.principal.user_id,
            &args.worker_id,
            &saved.id,
            now_ms,
        )
        .map_err(store_error)?;
    notify_changed_with_sink(services.events.as_ref(), &target.thread_id);
    to_json(&saved)
}

fn raise_run_budget(
    services: &Services,
    context: &RequestContext,
    args: RaiseRunBudgetArgs,
) -> Result<serde_json::Value, ServiceError> {
    let requested = args.requested.unwrap_or(100);
    let (thread_id, item_budget) = services
        .store
        .raise_run_item_budget(
            &context.principal.user_id,
            &args.run_id,
            requested,
            services.now_ms(),
        )
        .map_err(store_error)?
        .ok_or_else(|| ServiceError::new("not_found", "That run is unavailable.", false))?;
    notify_changed_with_sink(services.events.as_ref(), &thread_id);
    to_json(&RaiseRunBudgetResult {
        run_id: args.run_id,
        item_budget,
    })
}

fn decode<T: for<'de> Deserialize<'de>>(payload: serde_json::Value) -> Result<T, ServiceError> {
    super::super::support::decode(payload)
}

fn to_json<T: Serialize>(value: &T) -> Result<serde_json::Value, ServiceError> {
    super::super::support::to_json(value)
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct SaveAdhocRoleArgs {
    #[serde(alias = "workerId")]
    worker_id: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    summary: Option<String>,
    #[serde(default)]
    instructions: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct RaiseRunBudgetArgs {
    #[serde(alias = "runId")]
    run_id: String,
    #[serde(default, alias = "add", alias = "amount")]
    requested: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RaiseRunBudgetResult {
    run_id: String,
    item_budget: i64,
}

#[cfg(test)]
mod tests {
    use exec_domain::store::orchestration::ControlRunRequest;
    use exec_domain::store::Store;
    use exec_domain::VerifiedPrincipal;

    use super::super::support::active_org;

    #[test]
    fn save_as_role_requires_an_organization() {
        let principal = VerifiedPrincipal {
            user_id: "u1".to_string(),
            organization_id: None,
            organization_role: None,
        };
        let err = active_org(&principal).expect_err("Save-as-Role requires an organization");
        assert_eq!(err.code, "organization_required");
    }

    #[test]
    fn save_as_role_persists_stable_client_request_id_and_saved_role_id() {
        let store = Store::open_in_memory().unwrap();
        store
            .lock_connection()
            .unwrap()
            .execute_batch(
                "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u1','a@b.c',1,1);
                 INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
                   VALUES('r1','u1','Exec','local','/tmp/exec','main',1,1);
                 INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
                   VALUES('t1','r1','u1','Swarm',1,1,1,'main','/tmp/exec');
                 INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
                   VALUES('c1','t1','u1','Swarm','codex','generated',1,1);",
            )
            .unwrap();
        let control = store
            .ensure_control_run(ControlRunRequest {
                user_id: "u1",
                thread_id: "t1",
                conversation_id: "c1",
                objective: "Test",
                now_ms: 100,
            })
            .unwrap();
        let snap = r#"{"source":"adhoc","roleId":"adhoc_1234567890abcdef","slug":"adhoc-auditor","name":"Auditor","summary":"Checks migrations","instructions":"Inspect SQL","mutation":"read_only","planner":false,"canDelegate":true,"isolation":"shared","skillBody":null,"candidates":[{"position":0,"mode":"managed","agent":"codex","model":null,"effort":null}]}"#;
        store
            .lock_connection()
            .unwrap()
            .execute(
                "INSERT INTO orchestration_workers(
                   id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,
                   current_generation,created_at_ms,updated_at_ms,parent_worker_id,role,name,path,
                   role_source,role_snapshot_json
                 ) VALUES('w-adhoc',?1,'adhoc_123','Auditor',0,'read_only','Audit','Check','completed',1,100,100,?2,'orchestrator','auditor','/root/auditor','adhoc',?3)",
                (&control.run_id, &control.worker_id, snap),
            )
            .unwrap();

        let first = store
            .prepare_adhoc_role_save("u1", "w-adhoc", "save_first_request_1234", 200)
            .unwrap()
            .unwrap();
        let second = store
            .prepare_adhoc_role_save("u1", "w-adhoc", "save_second_request_5678", 300)
            .unwrap()
            .unwrap();
        assert_eq!(first.request_id, "save_first_request_1234");
        assert_eq!(second.request_id, "save_first_request_1234");
        assert!(first.snapshot.can_delegate);

        assert!(store
            .record_adhoc_saved_role("u1", "w-adhoc", "role_saved_99", 400)
            .unwrap());
        let after = store
            .prepare_adhoc_role_save("u1", "w-adhoc", "save_third_request_9999", 500)
            .unwrap()
            .unwrap();
        assert_eq!(after.saved_role_id.as_deref(), Some("role_saved_99"));
    }

    #[test]
    fn raise_run_budget_adds_at_least_100_and_clamps_at_10000() {
        let store = Store::open_in_memory().unwrap();
        store
            .lock_connection()
            .unwrap()
            .execute_batch(
                "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u1','a@b.c',1,1);
                 INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
                   VALUES('r1','u1','Exec','local','/tmp/exec','main',1,1);
                 INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
                   VALUES('t1','r1','u1','Swarm',1,1,1,'main','/tmp/exec');
                 INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
                   VALUES('c1','t1','u1','Swarm','codex','generated',1,1);",
            )
            .unwrap();
        let control = store
            .ensure_control_run(ControlRunRequest {
                user_id: "u1",
                thread_id: "t1",
                conversation_id: "c1",
                objective: "Test",
                now_ms: 100,
            })
            .unwrap();

        let (_, budget) = store
            .raise_run_item_budget("u1", &control.run_id, 25, 200)
            .unwrap()
            .unwrap();
        assert_eq!(budget, 200, "smaller increments raise by at least 100");

        let (_, clamped) = store
            .raise_run_item_budget("u1", &control.run_id, 50_000, 300)
            .unwrap()
            .unwrap();
        assert_eq!(clamped, 10_000, "budget clamps at 10000");
    }
}
