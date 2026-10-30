use super::tests::{fixture, open, registration};

#[test]
fn observed_worker_binding_rechecks_expiry_without_mcp_capability_issuance() {
    let (store, _dir, path) = fixture();
    store.mcp_client_create(registration(&path)).unwrap();
    let session = store.open_external_session(open(&path)).unwrap();
    store.lock_connection().unwrap().execute("INSERT INTO orchestration_workers(id,run_id,parent_worker_id,role,role_id,role_name,planner,mutation_capability,title,task,state,current_generation,created_at_ms,updated_at_ms,name,path)
        SELECT 'child',run_id,root_worker_id,'worker','role','Observer',0,'read_only','Child','Work','starting',1,1,1,'child','/root/child' FROM mcp_external_sessions WHERE session_id=?1",[&session.session_id]).unwrap();
    store.lock_connection().unwrap().execute("INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,harness_id,state,may_have_mutated)
        VALUES('child',1,0,'terminal','droid','admitting',0)",[]).unwrap();
    let result = store.orchestration_bind(
        "child",
        1,
        "conversation-1",
        Some("pty-child"),
        None,
        session.expires_at_ms + 1,
    );
    assert!(
        result.is_err() || matches!(result, Ok(crate::store::orchestration::Bind::Stale)),
        "a tool-less child must not cross the external lifetime fence"
    );
    let state: String = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT state FROM orchestration_worker_attempts WHERE worker_id='child'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_ne!(state, "running");
}
