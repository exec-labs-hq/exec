use crate::orchestration::types::OrchestrationAccess;
use crate::store::mcp_capabilities::CapabilityGrant;
use crate::store::orchestration::message_fixture::{swarm, Swarm, NOW};

fn ready() -> (Swarm, String) {
    let s = swarm();
    s.store.lock_connection().unwrap().execute_batch(
        "UPDATE threads SET kind='task',repository_id=NULL,branch='';
         UPDATE runs SET repository_id=NULL;
         UPDATE conversations SET purpose='personal',native_session_id='saved-native-id',adapter_version='test',state='idle';"
    ).unwrap();
    let token = s
        .store
        .issue_conversation_capability(
            "user-1",
            "thread-1",
            "conversation-1",
            &CapabilityGrant {
                run_id: Some(s.run_id.clone()),
                orchestration: OrchestrationAccess::Delegate,
                deadline_at_ms: NOW + 60_000,
            },
            NOW,
        )
        .unwrap();
    s.store.anchor_parent_wake(&s.run_id, NOW).unwrap();
    s.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_parent_wakes SET wakes_in_window=7 WHERE run_id=?1",
            [&s.run_id],
        )
        .unwrap();
    (s, token)
}

fn boot(s: &Swarm) {
    s.store.orchestration_reconcile(NOW + 10).unwrap();
    s.store
        .reconcile_orchestration_on_startup(NOW + 10)
        .unwrap();
}

fn root(s: &Swarm) -> (i64, String, String, bool) {
    s.store.lock_connection().unwrap().query_row(
        "SELECT worker.current_generation,attempt.state,worker.turn_phase,worker.children_closed_at_ms IS NOT NULL
         FROM orchestration_workers worker JOIN orchestration_worker_attempts attempt
           ON attempt.worker_id=worker.id AND attempt.generation=worker.current_generation WHERE worker.id=?1",
        [&s.root.id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)),
    ).unwrap()
}

#[test]
fn personal_root_recovery_preserves_virtual_identity_but_revokes_lost_process_grant() {
    let (s, token) = ready();
    boot(&s);
    assert_eq!(root(&s), (1, "running".into(), "idle".into(), false));
    assert!(s
        .store
        .verify_conversation_capability(&token, NOW + 11)
        .unwrap()
        .is_none());
    let db = s.store.lock_connection().unwrap();
    let (phase,closed,budget):(String,bool,i64)=db.query_row(
        "SELECT run.phase,run.children_closed_at_ms IS NOT NULL,wakes.wakes_in_window
         FROM runs run JOIN orchestration_parent_wakes wakes ON wakes.run_id=run.id WHERE run.id=?1",
        [&s.run_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
    ).unwrap();
    assert_eq!((phase.as_str(), closed, budget), ("running", false, 7));
}

#[test]
fn personal_root_recovery_never_preserves_other_scopes_or_closed_unresumable_chats() {
    for change in [
        "UPDATE conversations SET purpose=NULL",
        "UPDATE threads SET kind='repository',repository_id='repo-1',branch='main'; UPDATE runs SET repository_id='repo-1'",
        "UPDATE conversations SET native_session_id=NULL",
        "UPDATE conversations SET adapter_version=NULL",
        "INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,created_at_ms,updated_at_ms) VALUES('loop-1','user-1','','repo-1','nightly','Nightly','Check',1,1); UPDATE threads SET loop_id='loop-1'",
        "UPDATE conversations SET archived_at=1",
        "UPDATE conversations SET deleted_at=1",
        "UPDATE threads SET state='archived',archived_at=1",
        "UPDATE runs SET children_closed_at_ms=1",
        "UPDATE orchestration_workers SET children_closed_at_ms=1 WHERE parent_worker_id IS NULL",
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-2','other@example.com',1,1); UPDATE conversations SET user_id='user-2'",
    ] {
        let (s,_)=ready();
        s.store.lock_connection().unwrap().execute_batch(change).unwrap();
        boot(&s);
        assert_eq!(root(&s).1,"stopped","{change}");
    }
}

#[test]
fn personal_root_recovery_preserves_explicit_stop_intent() {
    let (s, _) = ready();
    let preview = s.store.stop_preview("user-1", &s.root.id).unwrap();
    let operation = s
        .store
        .begin_stop_operation("user-1", &s.root.id, &preview.tree_version, NOW + 1)
        .unwrap();
    boot(&s);
    assert_eq!(root(&s).1, "stopped");
    let pending = s.store.pending_stop_operations().unwrap();
    assert!(pending
        .iter()
        .any(|op| op.operation_id == operation.operation.operation_id));
}
