//! Personal archival is gated by confirmed Run-wide stops, with durable retry.
use super::*;
use crate::store::orchestration::message_fixture::{swarm, Swarm, NOW};
use crate::store::orchestration::{
    AdmissionLimits, AdmissionOutcome, AdmissionRefusal, InterfaceMode, StopScope,
};
use std::sync::{Arc, Mutex};

pub(super) fn fixture() -> Swarm {
    let fixture = swarm();
    let db = fixture.store.lock_connection().unwrap();
    db.execute_batch(
        "UPDATE threads SET kind='task',repository_id=NULL,branch='' WHERE id='thread-1';
        UPDATE conversations SET purpose='personal' WHERE id='conversation-1';
        UPDATE runs SET repository_id=NULL WHERE parent_conversation_id='conversation-1';
        INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
        VALUES('worker-chat','thread-1','user-1','Worker','codex',1,1);",
    )
    .unwrap();
    for (worker, state, conversation) in [
        (&fixture.a.id, "admitting", None),
        (&fixture.b.id, "running", Some("worker-chat")),
    ] {
        db.execute("INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,harness_id,child_conversation_id,state,may_have_mutated)
            VALUES(?1,1,0,'managed','codex',?2,?3,0)", rusqlite::params![worker,conversation,state]).unwrap();
    }
    let role = serde_json::json!({"v":1,"source":"builtin","roleId":"builtin_investigator","slug":"investigator","name":"Investigator","summary":"Inspect","instructions":"Inspect","mutation":"read_only","isolation":"shared","planner":false,"canDelegate":false,"candidates":[{"position":0,"mode":"managed","agent":"codex","model":null}]}).to_string();
    db.execute("INSERT INTO orchestration_queued_requests(queue_id,user_id,thread_id,parent_conversation_id,role_id,task,title,created_at_ms,parent_worker_id,parent_run_id,name,role_snapshot_json)
        VALUES('queued-personal','user-1','thread-1','conversation-1','builtin_investigator','Inspect','Inspect',?1,?2,?3,'queued',?4)", rusqlite::params![NOW,fixture.root.id,fixture.run_id,role]).unwrap();
    drop(db);
    fixture
}

struct Lease;
impl TaskArchiveLease for Lease {}
struct Supervisor {
    store: Arc<Store>,
    fail: bool,
    closed: Mutex<Vec<String>>,
}
impl TaskArchiveSupervisor for Supervisor {
    fn close_task_conversation<'a>(
        &'a self,
        user: &'a str,
        _: &'a str,
        conversation: &'a str,
    ) -> TaskArchiveCloseFuture<'a> {
        Box::pin(async move {
            let operations = self.store.pending_stop_operations().unwrap();
            assert_eq!(
                operations.len(),
                1,
                "personal stop intent precedes runtime teardown"
            );
            assert_eq!(operations[0].scope, StopScope::Run);
            assert!(self
                .store
                .archived_task_scope(user, conversation)
                .unwrap()
                .is_none());
            if self.fail {
                return Err(ServiceError::new(
                    "task_archive_pending",
                    "This task is still stopping. Try again.",
                    true,
                ));
            }
            for target in &operations[0].targets {
                self.store
                    .settle_confirmed_worker_stop(&target.worker_id, target.generation, NOW + 1)
                    .unwrap();
            }
            assert!(self
                .store
                .complete_stop_operation(&operations[0].operation_id, NOW + 2)
                .unwrap());
            self.closed.lock().unwrap().push(conversation.into());
            Ok(Box::new(Lease) as Box<dyn TaskArchiveLease>)
        })
    }
}

#[tokio::test]
async fn personal_archive_stops_queued_preparing_and_running_before_marker_and_refuses_retry() {
    let fixture = fixture();
    let supervisor = Supervisor {
        store: fixture.store.clone(),
        fail: false,
        closed: Mutex::new(Vec::new()),
    };
    archive_task_conversation_for_user(
        &supervisor,
        fixture.store.clone(),
        "user-1".into(),
        "conversation-1".into(),
    )
    .await
    .unwrap();
    assert!(fixture
        .store
        .archived_task_scope("user-1", "conversation-1")
        .unwrap()
        .is_some());
    let db = fixture.store.lock_connection().unwrap();
    let remaining:i64=db.query_row("SELECT (SELECT COUNT(*) FROM orchestration_queued_requests WHERE parent_run_id=?1)+(SELECT COUNT(*) FROM orchestration_worker_attempts a JOIN orchestration_workers w ON w.id=a.worker_id WHERE w.run_id=?1 AND a.state IN ('admitting','running'))",[&fixture.run_id],|r|r.get(0)).unwrap();
    assert_eq!(remaining, 0);
    let queued_state: String = db
        .query_row(
            "SELECT state FROM orchestration_workers WHERE id='queued-personal'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(queued_state, "stopped");
    let history: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM conversations WHERE id IN ('conversation-1','worker-chat')",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(history, 2);
    drop(db);
    let limits = AdmissionLimits {
        max_active_workers: 4,
        max_active_mutation_workers: 1,
        delegation_enabled: true,
    };
    assert!(matches!(
        fixture
            .store
            .admit_retry(
                "user-1",
                &fixture.b.id,
                0,
                InterfaceMode::Managed,
                "codex",
                None,
                None,
                limits,
                NOW + 3
            )
            .unwrap(),
        AdmissionOutcome::Refused(AdmissionRefusal::ParentClosed)
    ));
}

#[tokio::test]
async fn personal_archive_failed_teardown_leaves_marker_unset_and_durable_stop_pending() {
    let fixture = fixture();
    let supervisor = Supervisor {
        store: fixture.store.clone(),
        fail: true,
        closed: Mutex::new(Vec::new()),
    };
    assert!(archive_task_conversation_for_user(
        &supervisor,
        fixture.store.clone(),
        "user-1".into(),
        "conversation-1".into()
    )
    .await
    .is_err());
    assert!(fixture
        .store
        .archived_task_scope("user-1", "conversation-1")
        .unwrap()
        .is_none());
    assert_eq!(fixture.store.pending_stop_operations().unwrap().len(), 1);
    let retry = Supervisor {
        store: fixture.store.clone(),
        fail: false,
        closed: Mutex::new(Vec::new()),
    };
    archive_task_conversation_for_user(
        &retry,
        fixture.store.clone(),
        "user-1".into(),
        "conversation-1".into(),
    )
    .await
    .unwrap();
    assert!(fixture
        .store
        .archived_task_scope("user-1", "conversation-1")
        .unwrap()
        .is_some());
}

#[test]
fn personal_archive_store_cannot_hide_a_live_worker_or_pending_queue() {
    let fixture = fixture();
    assert!(fixture
        .store
        .archive_task_conversation("user-1", "conversation-1", 2)
        .is_err());
    assert!(fixture
        .store
        .archived_task_scope("user-1", "conversation-1")
        .unwrap()
        .is_none());
}

#[tokio::test]
async fn personal_archive_run_scope_includes_legacy_pathless_worker_in_same_run() {
    let fixture = fixture();
    fixture.store.lock_connection().unwrap().execute("INSERT INTO orchestration_workers(id,run_id,role_id,role_name,planner,mutation_capability,title,task,state,current_generation,created_at_ms,updated_at_ms)
        VALUES('pathless',?1,'builtin_investigator','Investigator',0,'read_only','Worker','Inspect','starting',1,1,1)",[&fixture.run_id]).unwrap();
    fixture.store.lock_connection().unwrap().execute("INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,harness_id,state,may_have_mutated)
        VALUES('pathless',1,0,'managed','codex','admitting',0)",[]).unwrap();
    let supervisor = Supervisor {
        store: fixture.store.clone(),
        fail: false,
        closed: Mutex::new(Vec::new()),
    };
    archive_task_conversation_for_user(
        &supervisor,
        fixture.store.clone(),
        "user-1".into(),
        "conversation-1".into(),
    )
    .await
    .unwrap();
    assert!(fixture
        .store
        .archived_task_scope("user-1", "conversation-1")
        .unwrap()
        .is_some());
}

#[test]
fn personal_archive_hidden_worker_id_is_never_a_task_archive_target() {
    let fixture = fixture();
    assert!(fixture
        .store
        .task_archive_candidate("user-1", "conversation-1")
        .is_ok());
    assert!(fixture
        .store
        .task_archive_candidate("user-1", "worker-chat")
        .is_err());
    assert!(fixture
        .store
        .archive_task_conversation("user-1", "worker-chat", 2)
        .is_err());
    fixture
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET parent_worker_id=NULL WHERE id=?1",
            [&fixture.b.id],
        )
        .unwrap();
    assert!(fixture
        .store
        .task_archive_candidate("user-1", "worker-chat")
        .is_err());
}
