//! Queue-only, mixed, unreadable-role and foreign-row Stop scopes.
use rusqlite::params;

use super::queued_tests::{admit_running, enqueue, fixture, queue_count, worker_state, NOW};
use crate::orchestration::types::WorkerRole;
use crate::store::orchestration::StopScope;
use crate::store::Store;

fn idle_branch(store: &Store, root: &str) -> String {
    let branch = admit_running(store, root, WorkerRole::Orchestrator);
    let db = store.lock_connection().unwrap();
    db.execute(
        "UPDATE orchestration_workers SET path='/root/branch' WHERE id=?1",
        [&branch],
    )
    .unwrap();
    db.execute("UPDATE orchestration_worker_attempts SET state='succeeded',ended_at_ms=?2 WHERE worker_id=?1", params![branch, NOW]).unwrap();
    branch
}

#[test]
fn queue_only_branch_stop_counts_cancels_and_records_a_completed_operation() {
    let (store, run, root) = fixture();
    let branch = idle_branch(&store, &root);
    enqueue(&store, "w_below", &run, &branch);
    let preview = store
        .stop_preview("user-1", &branch)
        .expect("queue-only preview");
    assert_eq!(
        (preview.active_target_count, preview.active_descendant_count),
        (1, 1)
    );
    let started = store
        .begin_stop_operation("user-1", &branch, &preview.tree_version, NOW + 1)
        .unwrap();
    assert_eq!(
        (started.operation.scope, started.operation.state.as_str()),
        (StopScope::Branch, "completed")
    );
    assert_eq!(started.operation.targets[0].worker_id, "w_below");
    assert_eq!(worker_state(&store, "w_below").as_deref(), Some("stopped"));
    assert_eq!(queue_count(&store), 0);
    assert!(store.pending_stop_operations().unwrap().is_empty());
    assert!(store.stop_preview("user-1", &branch).is_err());
}

#[test]
fn mixed_branch_preview_counts_active_and_queued_items() {
    let (store, run, root) = fixture();
    let branch = admit_running(&store, &root, WorkerRole::Orchestrator);
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_workers SET path='/root/branch' WHERE id=?1",
            [&branch],
        )
        .unwrap();
    enqueue(&store, "w_below", &run, &branch);
    let preview = store.stop_preview("user-1", &branch).unwrap();
    assert_eq!(
        (preview.active_target_count, preview.active_descendant_count),
        (2, 1)
    );
}

#[test]
fn unreadable_role_still_stops_keeping_task_and_minting_no_authority() {
    let (store, run, root) = fixture();
    let branch = idle_branch(&store, &root);
    enqueue(&store, "w_bad", &run, &branch);
    enqueue(&store, "w_good", &run, &branch);
    store.lock_connection().unwrap()
        .execute("UPDATE orchestration_queued_requests SET role_snapshot_json='{broken' WHERE queue_id='w_bad'", []).unwrap();
    let preview = store.stop_preview("user-1", &branch).unwrap();
    store
        .begin_stop_operation("user-1", &branch, &preview.tree_version, NOW + 1)
        .unwrap();
    assert_eq!(queue_count(&store), 0);
    let db = store.lock_connection().unwrap();
    let row: (String, String, String, bool) = db.query_row(
        "SELECT state,task,role_snapshot_json,planner FROM orchestration_workers WHERE id='w_bad'",
        [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).unwrap();
    assert_eq!(
        (row.0.as_str(), row.1.as_str(), row.2.as_str(), row.3),
        ("stopped", "Inspect", "{broken", false)
    );
    let mutation: String = db
        .query_row(
            "SELECT mutation_capability FROM orchestration_workers WHERE id='w_bad'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(mutation, "read_only");
}

#[test]
fn queued_rows_from_another_account_never_join_a_stop() {
    let (store, run, root) = fixture();
    let branch = idle_branch(&store, &root);
    enqueue(&store, "w_foreign", &run, &branch);
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE orchestration_queued_requests SET user_id='user-2' WHERE queue_id='w_foreign'",
            [],
        )
        .unwrap();
    assert!(store.stop_preview("user-1", &branch).is_err());
    assert_eq!(queue_count(&store), 1);
}

#[test]
fn legacy_default_snapshot_stops_preserving_title_key_and_request_hash() {
    let (store, run, root) = fixture();
    let branch = idle_branch(&store, &root);
    enqueue(&store, "w_legacy", &run, &branch);
    let key = "k".repeat(64);
    let hash = "h".repeat(64);
    store.lock_connection().unwrap().execute(
        "UPDATE orchestration_queued_requests SET role_snapshot_json='{}',item_key=?1,request_sha256=?2 WHERE queue_id='w_legacy'",
        params![key, hash],
    ).unwrap();
    let preview = store.stop_preview("user-1", &branch).unwrap();
    store
        .begin_stop_operation("user-1", &branch, &preview.tree_version, NOW + 1)
        .unwrap();
    let db = store.lock_connection().unwrap();
    let row: (String, String, String, String, String) = db.query_row(
        "SELECT state,title,item_key,request_sha256,role_snapshot_json FROM orchestration_workers WHERE id='w_legacy'",
        [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))).unwrap();
    assert_eq!(
        row,
        ("stopped".into(), "Inspect".into(), key, hash, "{}".into())
    );
}
