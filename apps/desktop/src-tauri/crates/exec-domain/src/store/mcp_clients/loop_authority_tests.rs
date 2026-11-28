use super::tests::{fixture, open, registration};
use crate::{
    orchestration::types::OrchestrationAccess,
    store::{mcp_capabilities::CapabilityGrant, orchestration::ControlRunRequest},
};

#[test]
fn managed_loop_parent_keeps_its_control_authority_after_external_schema_migration() {
    let (store, _dir, _path) = fixture();
    let now = chrono::Utc::now().timestamp_millis();
    let control = store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "thread-1",
            conversation_id: "conversation-1",
            objective: "Do work",
            now_ms: now,
        })
        .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO loops(id,user_id,repository_id,slug,name,goal,created_at_ms,updated_at_ms)
        VALUES('loop-one','user-1','repository-1','loop-one','Loop','Do work',1,1);",
        )
        .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET loop_id='loop-one',loop_version=1,trigger='manual' WHERE id=?1",
            [&control.run_id],
        )
        .unwrap();
    let token = store
        .issue_conversation_capability(
            "user-1",
            "thread-1",
            "conversation-1",
            &CapabilityGrant {
                run_id: Some(control.run_id),
                orchestration: OrchestrationAccess::Delegate,
                deadline_at_ms: now + 100_000,
            },
            now,
        )
        .unwrap();
    let scope = store
        .verify_conversation_capability(&token, now)
        .unwrap()
        .unwrap();
    assert!(
        store.conversation_controls_loop_run(&scope, now),
        "the ordinary managed Loop authority query must remain valid"
    );
}
#[test]
fn external_child_grant_cannot_obtain_loop_control() {
    let (store, _dir, path) = fixture();
    store.mcp_client_create(registration(&path)).unwrap();
    let session = store.open_external_session(open(&path)).unwrap();
    let now = chrono::Utc::now().timestamp_millis();
    let token = store
        .issue_conversation_capability(
            "user-1",
            "thread-1",
            "conversation-1",
            &CapabilityGrant {
                run_id: session.run_id,
                orchestration: OrchestrationAccess::Member,
                deadline_at_ms: session.expires_at_ms,
            },
            now,
        )
        .unwrap();
    let scope = store
        .verify_conversation_capability(&token, now)
        .unwrap()
        .unwrap();
    assert!(!store.conversation_controls_loop_run(&scope, now));
}

#[test]
fn pre_bind_loop_start_session_controls_its_loop_run_during_spawn_and_excludes_children() {
    let (store, _dir, _path) = fixture();
    let now = chrono::Utc::now().timestamp_millis();
    let loop_rec = store
        .save_loop_definition(&crate::store::loops::SaveDefinition {
            user_id: "user-1",
            loop_id: "loop-live",
            repository_id: Some("repository-1"),
            expected_version: None,
            name: "Count files",
            goal: "Count files and call loop_report.",
            schedule: None,
            state: crate::loops::schedule::ScheduleState::Enabled,
            time_limit_seconds: 300,
            settings: Some(&crate::loops::settings::LoopSettings::codex_for_tests()),
            plan_ref: None,
            now_ms: now,
        })
        .unwrap();
    let crate::store::runs::LoopRunAdmission::Admitted(run) = store
        .admit_manual_loop_run("user-1", &loop_rec.id, "req-pre-bind", now + 1)
        .unwrap()
    else {
        panic!("expected admitted Loop Run");
    };
    let claimed = store
        .claim_run_job("user-1", "loop-engine", now + 2)
        .unwrap()
        .expect("claimed job");
    let attempt = store
        .next_run_start_attempt(
            "user-1",
            &run.id,
            &claimed.worker_id,
            claimed.fence,
            now + 3,
        )
        .unwrap()
        .expect("start attempt");
    let key = format!("loop-run:{}:{attempt}", run.id);
    let launch = store.run_launch("user-1", &run.id).unwrap().unwrap();
    store
        .accept_start(&crate::store::sessions::NewStart {
            idempotency_key: &key,
            user_id: "user-1",
            spec_json: &launch.spec_json,
            spec_sha256: "0000000000000000000000000000000000000000000000000000000000000000",
            deadline_at_ms: launch.pursuit_deadline_at_ms,
            now_ms: now + 4,
        })
        .unwrap();
    let start = store.start_request(&key).unwrap().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,loop_id)
             VALUES(?1,'repository-1','user-1','Loop worktree',1,1,1,'exec/loop','/tmp/exec-wt',?2)",
            rusqlite::params![&start.thread_id, &loop_rec.id],
        )
        .unwrap();
    store
        .create_conversation_binding(crate::store::ledger::NewConversationBinding {
            id: &start.conversation_id,
            thread_id: &start.thread_id,
            user_id: "user-1",
            title: "Loop session",
            title_source: "generated",
            harness_id: "pi",
            selected_model_id: None,
            adapter_version: None,
            transcript_protocol: "v2",
            now: 1,
        })
        .unwrap();
    let token = store
        .issue_conversation_capability(
            "user-1",
            &start.thread_id,
            &start.conversation_id,
            &CapabilityGrant {
                run_id: Some(run.id.clone()),
                orchestration: OrchestrationAccess::Delegate,
                deadline_at_ms: launch.pursuit_deadline_at_ms,
            },
            now + 5,
        )
        .unwrap();
    let scope = store
        .verify_conversation_capability(&token, now + 5)
        .unwrap()
        .unwrap();
    // Before bind_started_run_job runs, parent_conversation_id is still NULL,
    // yet spawn_session connects to exec-mcp and calls tools/list right now!
    assert!(
        store.conversation_controls_loop_run(&scope, now + 5),
        "Loop session must receive loop_status/loop_history/loop_report during spawn_session before bind_started_run_job"
    );
    let status = store
        .loop_status("user-1", &run.id)
        .unwrap()
        .expect("loop_status pre-bind");
    assert_eq!(
        status.workspace.as_ref().map(|w| w.branch.as_str()),
        Some("exec/loop")
    );

    // A child conversation in the same thread & run must NOT receive Loop control!
    store
        .create_conversation_binding(crate::store::ledger::NewConversationBinding {
            id: "child-conv",
            thread_id: &start.thread_id,
            user_id: "user-1",
            title: "Child worker",
            title_source: "generated",
            harness_id: "pi",
            selected_model_id: None,
            adapter_version: None,
            transcript_protocol: "v2",
            now: 1,
        })
        .unwrap();
    let child_token = store
        .issue_conversation_capability(
            "user-1",
            &start.thread_id,
            "child-conv",
            &CapabilityGrant {
                run_id: Some(run.id),
                orchestration: OrchestrationAccess::Member,
                deadline_at_ms: launch.pursuit_deadline_at_ms,
            },
            now + 6,
        )
        .unwrap();
    let child_scope = store
        .verify_conversation_capability(&child_token, now + 6)
        .unwrap()
        .unwrap();
    assert!(!store.conversation_controls_loop_run(&child_scope, now + 6));
}
