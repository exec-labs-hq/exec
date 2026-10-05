use rusqlite::params;

use super::*;
use crate::store::orchestration::{
    AdmissionLimits, AdmissionOutcome, AdmissionRefusal, AdmitWorker, InterfaceMode,
    MutationCapability, QueueEnqueue,
};
use crate::store::Store;

const NOW: i64 = 1_700_000_000_000;

fn fixture() -> Store {
    let store = Store::open_in_memory().unwrap();
    {
        let connection = store.lock_connection().unwrap();
        connection
            .execute_batch(
                "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.test',1,1);
                 INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
                   VALUES('repo-1','user-1','Exec','local','/tmp/exec','main',1,1);
                 INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
                   VALUES('thread-1','repo-1','user-1','One',1,1,1,'main','/tmp/exec-1');
                 INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
                   VALUES('conv-1','thread-1','user-1','One','codex',1,1);
                 INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,created_at_ms,updated_at_ms)
                   VALUES('loop-1','user-1','','repo-1','nightly','Nightly','Keep CI green',1,1);
                 INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
                                  thread_id,parent_conversation_id,phase,brief_snapshot,max_run_seconds,
                                  report_timestamp_ms,created_at_ms,updated_at_ms,pursuit_id)
                   VALUES('run-1','loop-1',1,'user-1','','repo-1',1,'schedule','thread-1','conv-1','running','b',60,1,1,1,'p1');",
            )
            .unwrap();
    }
    store
}

fn admit(store: &Store) -> AdmissionOutcome {
    store
        .admit_worker(&AdmitWorker {
            user_id: "user-1",
            thread_id: "thread-1",
            parent_conversation_id: "conv-1",
            role_id: "role_test",
            role_name: "Tester",
            mutation_capability: MutationCapability::ReadOnly,
            planner_capability: false,
            candidate_position: 0,
            interface_mode: InterfaceMode::Managed,
            harness_id: "codex",
            model_id: None,
            model_effort: None,
            title: "Look",
            task: "Look at the callers.",
            delegation_receipt_id: None,
            limits: AdmissionLimits {
                max_active_workers: 4,
                max_active_mutation_workers: 1,
                delegation_enabled: true,
            },
            now_ms: NOW,
        })
        .unwrap()
}

fn enqueue(store: &Store) -> Result<String, String> {
    store.queue_enqueue(&QueueEnqueue {
        user_id: "user-1",
        thread_id: "thread-1",
        parent_conversation_id: "conv-1",
        role_id: "role_test",
        task: "Later",
        title: "Later",
        requested_agent_id: None,
        idempotency_key: None,
        delegation_receipt_id: None,
        parent_worker_id: None,
        tree_role: None,
        now_ms: NOW,
    })
}

fn try_close(store: &Store) -> Result<(), Outstanding> {
    let mut connection = store.lock_connection().unwrap();
    let transaction = connection.transaction().unwrap();
    let result = close_if_idle(&transaction, "run-1", NOW).unwrap();
    if result.is_ok() {
        transaction.commit().unwrap();
    }
    result
}

fn closed(store: &Store) -> bool {
    store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT children_closed_at_ms IS NOT NULL FROM runs WHERE id='run-1'",
            [],
            |row| row.get(0),
        )
        .unwrap()
}

#[test]
fn an_idle_run_closes_and_a_second_close_changes_nothing() {
    let store = fixture();
    assert_eq!(try_close(&store), Ok(()));
    assert!(closed(&store));
    assert_eq!(try_close(&store), Ok(()));
}

#[test]
fn a_queued_child_prevents_settlement() {
    let store = fixture();
    enqueue(&store).unwrap();
    assert_eq!(
        try_close(&store),
        Err(Outstanding {
            queued: 1,
            admitting: 0,
            running: 0
        })
    );
    assert!(
        !closed(&store),
        "a refused close leaves children free to be admitted"
    );
}

#[test]
fn an_admitting_child_prevents_settlement() {
    let store = fixture();
    assert!(matches!(admit(&store), AdmissionOutcome::Admitted(_)));
    assert_eq!(
        try_close(&store),
        Err(Outstanding {
            queued: 0,
            admitting: 1,
            running: 0
        })
    );
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_worker_attempts SET state='running'",
            [],
        )
        .unwrap();
    assert_eq!(
        try_close(&store),
        Err(Outstanding {
            queued: 0,
            admitting: 0,
            running: 1
        })
    );
}

#[test]
fn a_child_started_after_the_gate_closes_is_refused_and_nothing_is_created() {
    let store = fixture();
    try_close(&store).unwrap();
    assert!(matches!(
        admit(&store),
        AdmissionOutcome::Refused(AdmissionRefusal::ParentClosed)
    ));
    let connection = store.lock_connection().unwrap();
    let workers: i64 = connection
        .query_row("SELECT COUNT(*) FROM orchestration_workers", [], |row| {
            row.get(0)
        })
        .unwrap();
    let runs: i64 = connection
        .query_row("SELECT COUNT(*) FROM runs", [], |row| row.get(0))
        .unwrap();
    assert_eq!(
        (workers, runs),
        (0, 1),
        "no worker, and no new Run for a finished Loop Run"
    );
}

#[test]
fn a_child_queued_before_settlement_is_refused_after_it() {
    let store = fixture();
    assert!(enqueue(&store).is_ok());
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET phase='settled',outcome='succeeded',ended_at_ms=2",
            [],
        )
        .unwrap();
    assert!(
        enqueue(&store).is_err(),
        "no new request under a settled Loop Run"
    );
    assert!(matches!(
        admit(&store),
        AdmissionOutcome::Refused(AdmissionRefusal::ParentClosed)
    ));
}

#[test]
fn queued_children_are_counted_and_cancelled_by_parent_run_id() {
    let store = fixture();
    enqueue(&store).unwrap();
    {
        let connection = store.lock_connection().unwrap();
        assert_eq!(outstanding(&connection, "run-1").unwrap().queued, 1);
        // Another conversation's queued request is untouched by a cancel of run-1.
        connection
            .execute(
                "INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
                 VALUES('conv-2','thread-1','user-1','Two','codex',1,1)",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO orchestration_queued_requests(queue_id,user_id,thread_id,parent_conversation_id,
                   role_id,task,title,created_at_ms,parent_run_id) VALUES('q-other','user-1','thread-1','conv-2','r','t','t',1,NULL)",
                [],
            )
            .unwrap();
        assert_eq!(cancel_queued(&connection, "run-1").unwrap(), 1);
        assert_eq!(
            cancel_queued(&connection, "run-1").unwrap(),
            0,
            "idempotent"
        );
        let left: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM orchestration_queued_requests",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(left, 1);
    }
}

#[test]
fn a_chat_parent_behaves_as_before() {
    let store = fixture();
    {
        let connection = store.lock_connection().unwrap();
        connection
            .execute(
                "UPDATE runs SET loop_id=NULL,loop_version=NULL,pursuit_id=NULL,trigger='chat'",
                params![],
            )
            .unwrap();
    }
    assert!(matches!(admit(&store), AdmissionOutcome::Admitted(_)));
    assert!(enqueue(&store).is_ok());
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET phase='settled',outcome='succeeded',ended_at_ms=2",
            [],
        )
        .unwrap();
    assert!(
        matches!(admit(&store), AdmissionOutcome::Admitted(_)),
        "a chat Run is replaced, as today"
    );
}

#[test]
fn a_forced_close_sets_the_gate_whatever_is_outstanding() {
    let store = fixture();
    enqueue(&store).unwrap();
    {
        let mut connection = store.lock_connection().unwrap();
        let transaction = connection.transaction().unwrap();
        force_close(&transaction, "run-1", NOW).unwrap();
        transaction.commit().unwrap();
    }
    assert!(closed(&store));
    assert!(loop_parent(&store.lock_connection().unwrap(), "conv-1")
        .unwrap()
        .is_some_and(|p| !p.open));
}
