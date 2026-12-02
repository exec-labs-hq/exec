use std::sync::Arc;

use exec_domain::cloud_api::orchestration::{Role, RoleCandidate};
use exec_domain::harness_host::runtime::HarnessHostRuntime;
use exec_domain::orchestration::service::DelegateRequest;
use exec_domain::tasks::TaskService;

use super::super::executor_select::SwarmExecutors;
use super::super::tests::{item, setup, NOW};
use super::super::OrchestrationEngine;
use super::HarnessManagedExecutor;

#[test]
fn opencode_read_only_falls_back_before_preparing_a_conversation() {
    check_admission(false, "codex", 1);
}

#[test]
fn opencode_mutating_still_prepares_the_primary_conversation() {
    check_admission(true, "opencode", 0);
}

fn check_admission(mutating: bool, expected_agent: &str, expected_position: i64) {
    let h = setup();
    for agent in ["opencode", "codex"] {
        h.store
            .set_harness_enabled("user-1", agent, true, NOW)
            .unwrap();
    }
    let candidates = ["opencode", "codex"]
        .into_iter()
        .enumerate()
        .map(|(position, agent)| RoleCandidate {
            position: position as i64,
            interface_mode: "managed".into(),
            harness_id: agent.into(),
            model_id: None,
            model_effort: None,
        })
        .collect();
    h.sources.custom_roles.lock().unwrap().push(Role {
        id: "role-opencode-policy".into(),
        built_in: false,
        slug: "opencode-policy".into(),
        name: "OpenCode policy".into(),
        summary: "Check admission".into(),
        instructions: "Inspect the worktree".into(),
        mutation_capability: if mutating { "mutating" } else { "read_only" }.into(),
        planner_capability: false,
        can_delegate: false,
        skill_id: None,
        candidates,
        route_customized: false,
        route_degraded: false,
    });
    let mut worker = item("reader", "Inspect the worktree");
    worker.role = Some("opencode-policy".into());
    let worker_id = h
        .service
        .delegate(
            &h.root_conv,
            &DelegateRequest {
                items: vec![worker],
                window: None,
            },
            NOW,
        )
        .unwrap()
        .receipts[0]
        .worker_id
        .clone();

    let temp = tempfile::tempdir().unwrap();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let harness = Arc::new(HarnessHostRuntime::new(
        h.store.clone(),
        temp.path().join("artifacts"),
        None,
        "test".into(),
    ));
    let tasks = Arc::new(TaskService::new(temp.path().join("tasks")).unwrap());
    let managed =
        HarnessManagedExecutor::new(h.store.clone(), harness, tasks, runtime.handle().clone());
    let engine = OrchestrationEngine::new(
        h.store.clone(),
        h.service.clone(),
        SwarmExecutors::new(managed, h.terminal.clone()),
        None,
    );
    assert_eq!(engine.launch_pass(NOW + 1).unwrap(), 1);
    let connection = h.store.lock_connection().unwrap();
    let prepared: (String, i64, String) = connection.query_row(
        "SELECT a.harness_id,a.candidate_position,c.harness_id FROM orchestration_worker_attempts a JOIN conversations c ON c.id=a.child_conversation_id WHERE a.worker_id=?1",
        [&worker_id], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?)),
    ).unwrap();
    assert_eq!(
        prepared,
        (
            expected_agent.into(),
            expected_position,
            expected_agent.into()
        )
    );
    let open_code_rows: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM conversations WHERE harness_id='opencode'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(open_code_rows, i64::from(mutating));
}
