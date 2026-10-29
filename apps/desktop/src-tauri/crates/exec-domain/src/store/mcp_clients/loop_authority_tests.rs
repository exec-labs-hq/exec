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
    store.lock_connection().unwrap().execute_batch("INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,created_at_ms,updated_at_ms)
        VALUES('loop-one','user-1','','repository-1','loop-one','Loop','Do work',1,1);").unwrap();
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
