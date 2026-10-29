use super::tests::{fixture, open, registration};

#[test]
fn external_disconnect_keeps_child_process_as_durable_stop_target() {
    let (store, _dir, path) = fixture();
    store.mcp_client_create(registration(&path)).unwrap();
    let session = store.open_external_session(open(&path)).unwrap();
    let run_id = session.run_id.as_ref().unwrap();
    store.lock_connection().unwrap().execute("INSERT INTO orchestration_workers(id,run_id,parent_worker_id,role,role_id,role_name,planner,mutation_capability,title,task,state,current_generation,created_at_ms,updated_at_ms,name,path)
        SELECT 'child',?1,root_worker_id,'worker','role','Worker',0,'read_only','Child','Work','active',1,1,1,'child','/root/child' FROM mcp_external_sessions WHERE session_id=?2",rusqlite::params![run_id,session.session_id]).unwrap();
    store.lock_connection().unwrap().execute("INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,harness_id,state,may_have_mutated,started_at_ms)
        VALUES('child',1,0,'managed','codex','running',0,1)",[]).unwrap();
    let now = chrono::Utc::now().timestamp_millis();
    store
        .close_external_session(&session.session_id, now)
        .unwrap();
    assert_eq!(
        store.settle_closed_external_runs(now).unwrap(),
        0,
        "child still owns a process"
    );
    let targets: Vec<String> = store
        .lock_connection()
        .unwrap()
        .prepare("SELECT worker_id FROM orchestration_stop_operation_targets")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(targets, ["child"]);
    store
        .settle_worker_attempt(
            "child",
            1,
            "stopped",
            Some("external_session_ended"),
            now + 1,
        )
        .unwrap();
    assert_eq!(store.settle_closed_external_runs(now + 2).unwrap(), 1);
}

#[test]
fn console_stop_retires_external_session_before_root_settlement() {
    let (store, _dir, path) = fixture();
    store.mcp_client_create(registration(&path)).unwrap();
    let session = store.open_external_session(open(&path)).unwrap();
    let now = chrono::Utc::now().timestamp_millis();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET children_closed_at_ms=?2 WHERE id=?1",
            rusqlite::params![session.run_id, now],
        )
        .unwrap();
    assert!(store
        .validate_external_session(&session.session_id, "user-1", "org-1", 1, 1, now)
        .unwrap()
        .is_none());
    assert_eq!(store.settle_closed_external_runs(now).unwrap(), 1);
    assert_eq!(
        store
            .mcp_client_active_session_count(&session.connection_id, now)
            .unwrap(),
        0
    );
}
