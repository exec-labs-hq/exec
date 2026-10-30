//! Production executor effects through the daemon's real service wiring.
use std::os::unix::fs::PermissionsExt;
use std::sync::Arc;
use std::time::Duration;

use exec_domain::pty::PtyManager;
use exec_domain::store::orchestration::{
    AdmissionLimits, AdmissionOutcome, AdmitWorker, InterfaceMode, MutationCapability,
};

use super::super::OrchestrationEngine;
use super::TerminalLaunchRequest;

const AGENT: &str = "terminal:curated:antigravity";

struct Cleanup(Arc<PtyManager>);
impl Drop for Cleanup {
    fn drop(&mut self) {
        self.0.close_all();
    }
}

#[tokio::test]
async fn production_terminal_launch_and_input_have_real_external_effects() {
    let root = tempfile::tempdir().unwrap();
    let daemon = crate::boot::boot_test_fixture(root.path()).unwrap();
    let services = &daemon.services;
    let _cleanup = Cleanup(services.ptys.clone());
    let cwd = root.path().join("workspace $(literal)");
    std::fs::create_dir(&cwd).unwrap();
    let cwd = cwd.canonicalize().unwrap();
    services.store.lock_connection().unwrap().execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','u@test',1,1);
         INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at) VALUES('r','u','R','local','/tmp','main',1,1);
         INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('t','r','u','T',1,1,1,'b','/tmp');
         INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at) VALUES('c','t','u','C','codex','generated',1,1);"
    ).unwrap();
    let mut thread = services.store.thread("u", "t").unwrap().unwrap();
    thread.worktree_path = cwd.to_str().unwrap().into();
    services.store.upsert_thread("u", &thread).unwrap();
    let program = root.path().join("fixture-agent");
    // Literal argv and environment reach a real process. The fixture then waits
    // for one composer line, so a successful write has an observable disk effect.
    std::fs::write(
        &program,
        r#"#!/bin/sh
pwd > cwd
printf '%s\n' "$@" > argv
printf '%s\n' "$EXEC_MCP_TOKEN" "$EXEC_WORKER_PORT_OFFSET" > env
printf ready > ready
IFS= read -r line
printf '%s' "$line" > input
"#,
    )
    .unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
    services
        .terminal_agents
        .set_curated_executable(&services.store, "u", AGENT, program.to_str())
        .unwrap();
    let now = services.now_ms();
    let control = services
        .store
        .ensure_control_run(exec_domain::store::orchestration::ControlRunRequest {
            user_id: "u",
            thread_id: "t",
            conversation_id: "c",
            objective: "PTY regression",
            now_ms: now,
        })
        .unwrap();

    let AdmissionOutcome::Admitted(admission) = services
        .store
        .admit_worker(&AdmitWorker {
            user_id: "u",
            thread_id: "t",
            parent_conversation_id: "c",
            role_id: "tester",
            role_name: "Tester",
            mutation_capability: MutationCapability::ReadOnly,
            planner_capability: false,
            candidate_position: 0,
            interface_mode: InterfaceMode::Terminal,
            harness_id: "antigravity",
            model_id: None,
            model_effort: None,
            title: "Task",
            task: "Inspect $(literal); do not execute",
            delegation_receipt_id: None,
            limits: AdmissionLimits {
                max_active_workers: 4,
                max_active_mutation_workers: 1,
                delegation_enabled: true,
            },
            now_ms: now,
        })
        .unwrap()
    else {
        panic!("worker admitted")
    };
    services.store.lock_connection().unwrap().execute(
        "UPDATE orchestration_workers SET child_worktree_path=?2, port_offset=10,
         path='/root/terminal', parent_worker_id=(SELECT id FROM orchestration_workers WHERE run_id=?3 AND path='/root') WHERE id=?1",
        (&admission.worker_id, cwd.to_str().unwrap(), &control.run_id),
    ).unwrap();
    let engine = OrchestrationEngine::from_services(services);
    let terminal = &engine.executors().terminal;
    let attempt = super::super::launch::list_admitting_attempts(&services.store)
        .unwrap()
        .into_iter()
        .find(|a| a.worker_id == admission.worker_id)
        .unwrap();
    let pty_id = super::terminal_slot_id(&admission.worker_id, admission.generation);
    let outcome = super::super::executor_select::launch_attempt(
        &services.store,
        engine.executors(),
        &attempt,
        now,
    )
    .unwrap();
    assert_eq!(
        outcome,
        super::super::executor_select::LaunchOutcome::TerminalRunning {
            pty_id: pty_id.clone()
        }
    );
    let request = TerminalLaunchRequest {
        user_id: "u".into(),
        thread_id: "t".into(),
        run_id: admission.run_id,
        worker_id: admission.worker_id,
        generation: admission.generation,
        candidate_position: 0,
        agent_id: "antigravity".into(),
        pty_id: pty_id.clone(),
        prompt: "Inspect $(literal); do not execute".into(),
        cwd: Some(cwd.to_str().unwrap().into()),
        mcp_token: None,
        port_offset: Some(10),
        mutating: false,
    };
    tokio::time::timeout(Duration::from_secs(5), async {
        while !cwd.join("ready").exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("successful spawn must run the agent");
    assert!(services.ptys.is_live(&pty_id));
    assert_eq!(
        std::fs::read_to_string(cwd.join("cwd")).unwrap().trim(),
        cwd.to_str().unwrap()
    );
    let environment = std::fs::read_to_string(cwd.join("env")).unwrap();
    let issued_token = environment.lines().next().unwrap();
    assert!(
        !issued_token.is_empty(),
        "the curated terminal receives Exec tools"
    );
    let issued_scope = services
        .store
        .verify_conversation_capability(issued_token, now)
        .unwrap()
        .expect("the terminal token must identify its bound worker");
    assert_eq!(issued_scope.conversation_id, request.worker_id);
    assert_eq!(environment.lines().nth(1), Some("10"));
    let argv = std::fs::read_to_string(cwd.join("argv")).unwrap();
    assert!(
        argv.contains("--prompt-interactive\n")
            && argv.contains("Inspect $(literal); do not execute"),
        "{argv}"
    );
    let payload = terminal
        .write_composer_input(&pty_id, "directive $(literal)\n")
        .unwrap();
    assert_eq!(payload, "directive $(literal)\r");
    tokio::time::timeout(Duration::from_secs(5), async {
        while services.ptys.is_live(&pty_id) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("fixture exits after receiving input");
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let state: String = services.store.lock_connection().unwrap().query_row(
                "SELECT state FROM orchestration_worker_attempts WHERE worker_id=?1 AND generation=?2",
                (&request.worker_id, request.generation), |r| r.get(0)).unwrap();
            if state == "succeeded" { break; }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }).await.expect("canonical exit finalizes the attempt");
    let events = services
        .store
        .terminal_runtime_events("u", &request.worker_id, request.generation)
        .unwrap();
    assert!(
        events.iter().any(|e| e.event.type_
            == exec_domain::harness_host::protocol::HarnessRuntimeEventType::TurnAborted),
        "{events:?}"
    );
    assert_eq!(
        std::fs::read_to_string(cwd.join("input")).unwrap(),
        "directive $(literal)"
    );
    assert!(terminal
        .write_composer_input("missing-pty", "directive")
        .is_err());
    let token = services
        .store
        .issue_conversation_capability(
            "u",
            "t",
            &request.worker_id,
            &exec_domain::store::mcp_capabilities::CapabilityGrant {
                run_id: Some(request.run_id.clone()),
                orchestration: exec_domain::orchestration::types::OrchestrationAccess::Member,
                deadline_at_ms: now + 60_000,
            },
            now,
        )
        .unwrap();
    let mut explicit = request.clone();
    explicit.pty_id = "explicit-context".into();
    explicit.mcp_token = Some(token.clone());
    std::fs::remove_file(cwd.join("ready")).unwrap();
    terminal.spawn_terminal(&explicit, now).unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        while !cwd.join("ready").exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let environment = std::fs::read_to_string(cwd.join("env")).unwrap();
    assert_eq!(environment.lines().next(), Some(token.as_str()));
    let scope = services
        .store
        .verify_conversation_capability(&token, services.now_ms())
        .unwrap()
        .unwrap();
    assert_eq!(scope.conversation_id, request.worker_id);
    assert!(!std::fs::read_to_string(cwd.join("argv"))
        .unwrap()
        .contains(&token));
    terminal
        .write_composer_input(&explicit.pty_id, "done")
        .unwrap();
    terminal.terminate_process_group(&explicit.pty_id).unwrap();
    let mut invalid = request;
    invalid.agent_id = "terminal:custom:missing".into();
    invalid.pty_id = "missing-agent".into();
    assert!(terminal.spawn_terminal(&invalid, now).is_err());
    assert!(!services.ptys.is_live("missing-agent"));
    drop(_cleanup);
    tokio::task::spawn_blocking(move || drop(daemon))
        .await
        .unwrap();
}
