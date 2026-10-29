use super::*;

#[test]
fn failed_target_with_retained_lease_keeps_stop_pending() {
    let store = fixture();
    let root = root(&store);
    let leaf = admit(&store, &root.worker_id, WorkerRole::Worker);
    let preview = store.stop_preview("user-1", &leaf).unwrap();
    let operation = store
        .begin_stop_operation("user-1", &leaf, &preview.tree_version, NOW + 1)
        .unwrap()
        .operation;
    let connection = store.lock_connection().unwrap();
    connection.execute("UPDATE orchestration_worker_attempts SET state='failed',failure_code='quiescence_unconfirmed',ended_at_ms=1700000000001 WHERE worker_id=?1", [&leaf]).unwrap();
    connection.execute("INSERT INTO worktree_write_lease_fences(worktree_key,last_fence,updated_at_ms) VALUES('retained-stop-lease',1,?1)", [NOW]).unwrap();
    connection.execute("INSERT INTO worktree_write_leases(worktree_key,run_id,holder_worker_id,holder_generation,fence,acquired_at_ms) VALUES('retained-stop-lease',?1,?2,1,1,?3)", rusqlite::params![root.run_id, leaf, NOW]).unwrap();
    drop(connection);
    assert!(
        !store
            .complete_stop_operation(&operation.operation_id, NOW + 2)
            .unwrap(),
        "unknown quiescence must retain the stop obligation"
    );
    assert_eq!(store.pending_stop_operations().unwrap().len(), 1);
    assert!(
        store.orchestration_any_live(&operation.targets).unwrap(),
        "a retained lease must fence promotion"
    );
    assert!(
        !store
            .settle_confirmed_worker_stop(&leaf, 2, NOW + 3)
            .unwrap(),
        "stale generations cannot release the lease"
    );
    assert!(!store
        .complete_stop_operation(&operation.operation_id, NOW + 3)
        .unwrap());
    assert!(store
        .settle_confirmed_worker_stop(&leaf, 1, NOW + 4)
        .unwrap());
    assert_eq!(
        store
            .worker_scope("user-1", &leaf)
            .unwrap()
            .unwrap()
            .attempt_state,
        "failed"
    );
    let failure: String = store.lock_connection().unwrap().query_row(
        "SELECT failure_code FROM orchestration_worker_attempts WHERE worker_id=?1 AND generation=1", [&leaf], |row| row.get(0),
    ).unwrap();
    assert_eq!(failure, "quiescence_unconfirmed");
    assert!(store
        .complete_stop_operation(&operation.operation_id, NOW + 5)
        .unwrap());
}
