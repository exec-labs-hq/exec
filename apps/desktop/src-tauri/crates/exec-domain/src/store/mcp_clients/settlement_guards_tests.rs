use super::tests::{fixture, open, registration};

#[test]
fn acknowledge_cannot_settle_a_run_with_actual_native_work() {
    let (store, _dir, path) = fixture();
    store.mcp_client_create(registration(&path)).unwrap();
    let session = store.open_external_session(open(&path)).unwrap();
    let now = chrono::Utc::now().timestamp_millis();
    store
        .retain_external_mcp_work(&session.session_id, "native-original", "user-1", 1, now)
        .unwrap();
    assert!(!store
        .acknowledge_run("user-1", session.run_id.as_ref().unwrap(), now + 1)
        .unwrap());
}
#[test]
fn external_settlement_waits_for_unconfirmed_child_write_lease() {
    let (store, _dir, path) = fixture();
    store.mcp_client_create(registration(&path)).unwrap();
    let session = store.open_external_session(open(&path)).unwrap();
    let now = chrono::Utc::now().timestamp_millis();
    store.lock_connection().unwrap().execute("INSERT INTO orchestration_workers(id,run_id,parent_worker_id,role,role_id,role_name,planner,mutation_capability,title,task,state,current_generation,created_at_ms,updated_at_ms,name,path)
        SELECT 'child',run_id,root_worker_id,'worker','role','Writer',0,'mutating','Child','Work','active',1,1,1,'child','/root/child' FROM mcp_external_sessions WHERE session_id=?1",[&session.session_id]).unwrap();
    store.lock_connection().unwrap().execute_batch("INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,harness_id,state,may_have_mutated,started_at_ms)
        VALUES('child',1,0,'managed','codex','running',1,1);
        INSERT INTO worktree_write_lease_fences(worktree_key,last_fence,updated_at_ms) VALUES('thread-1',1,1);
        INSERT INTO worktree_write_leases(worktree_key,run_id,holder_worker_id,holder_generation,fence,acquired_at_ms)
        SELECT 'thread-1',run_id,'child',1,1,1 FROM orchestration_workers WHERE id='child';").unwrap();
    store
        .fail_unquiesced_worker_attempt("child", 1, now)
        .unwrap();
    store
        .close_external_session(&session.session_id, now + 1)
        .unwrap();
    assert_eq!(
        store.settle_closed_external_runs(now + 2).unwrap(),
        0,
        "failed attempt still owns an unconfirmed process lease"
    );
    assert!(!store
        .acknowledge_run("user-1", session.run_id.as_ref().unwrap(), now + 3)
        .unwrap());
    store
        .settle_confirmed_worker_stop("child", 1, now + 4)
        .unwrap();
    assert_eq!(store.settle_closed_external_runs(now + 5).unwrap(), 1);
}
