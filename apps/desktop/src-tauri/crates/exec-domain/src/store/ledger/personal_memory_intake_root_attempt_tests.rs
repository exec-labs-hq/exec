//! The root's own coordinator attempt must not hide the personal chat.

use super::personal_memory_intake_fixture::*;
use super::*;
use crate::harness_host::protocol::ItemUpsertEventNormalizedStatus as Status;
use crate::store::orchestration::ControlRunRequest;

fn link(store: &Store, worker: &str, parent: &str, conversation: &str) {
    let connection = store.lock_connection().unwrap();
    {
        connection
            .execute(
                "INSERT INTO orchestration_workers(id,run_id,role_id,role_name,planner,
                   mutation_capability,title,task,state,current_generation,created_at_ms,
                   updated_at_ms,parent_worker_id)
                 SELECT ?1,run_id,'investigator','Investigator',0,'read_only','Check','Check',
                   'active',1,1,1,id FROM orchestration_workers WHERE id=?2",
                params![worker, parent],
            )
            .unwrap();
    }
    connection
        .execute(
            "INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,
               interface_mode,harness_id,child_conversation_id,state,may_have_mutated)
             VALUES(?1,1,0,'managed','codex',?2,'running',0)",
            params![worker, conversation],
        )
        .unwrap();
}

fn converse(store: &Store, conversation: &str, id: &str) {
    turn(
        store,
        conversation,
        id,
        ContentOrigin::HumanProvided,
        "hello",
    )
    .unwrap();
    upsert(
        store,
        conversation,
        id,
        &format!("a-{id}"),
        "assistant.message",
        Status::Succeeded,
        vec![block("text", "assistant.text", 0, "Noted.")],
    );
}

#[test]
fn a_root_with_its_own_coordinator_attempt_still_enqueues_human_and_assistant() {
    let store = fixture();
    let root = store
        .ensure_control_run(ControlRunRequest {
            user_id: "user-1",
            thread_id: "personal-thread",
            conversation_id: "personal",
            objective: "Personal work",
            now_ms: 1,
        })
        .unwrap();
    let coordinator: String = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT id FROM orchestration_workers WHERE run_id=?1 AND parent_worker_id IS NULL",
            [&root.run_id],
            |row| row.get(0),
        )
        .unwrap();
    let linked: i64 = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM orchestration_worker_attempts WHERE worker_id=?1 AND child_conversation_id='personal'",
            [&coordinator],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        linked, 1,
        "the root's coordinator attempt links to its chat"
    );
    // A true delegated worker in the same thread stays hidden.
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET purpose='personal' WHERE id='worker'",
            [],
        )
        .unwrap();
    link(&store, "delegate", &coordinator, "worker");

    converse(&store, "personal", "root-1");
    converse(&store, "worker", "worker-1");

    let queued = rows(&store);
    assert_eq!(queued.len(), 2, "human and assistant from the root only");
    assert!(queued.iter().all(|row| row.1 == "personal"));
    assert_eq!(queued[0].0.split(':').nth(2), Some("assistant"));
    assert_eq!(queued[1].0, "outbox:personal:user:root-1");
}
