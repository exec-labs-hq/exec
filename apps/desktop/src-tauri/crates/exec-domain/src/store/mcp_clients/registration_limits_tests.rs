use super::tests::{fixture, registration};

#[test]
fn expired_registration_history_does_not_exhaust_active_approval_limit() {
    let (store, _dir, path) = fixture();
    for index in 0..64 {
        let mut request = registration(&path);
        request.connection_id = format!("expired-{index}");
        request.now_ms -= 200_000;
        request.expires_at_ms -= 200_000;
        store.mcp_client_create(request).unwrap();
    }
    assert!(store.mcp_client_create(registration(&path)).is_ok());
}
#[test]
fn active_registration_stays_visible_after_many_revocations() {
    let (store, _dir, path) = fixture();
    store.mcp_client_create(registration(&path)).unwrap();
    let now = chrono::Utc::now().timestamp_millis();
    let guard = store.lock_connection().unwrap();
    for index in 0..130 {
        guard.execute("INSERT INTO mcp_clients(connection_id,credential_hash,user_id,organization_id,account_epoch,label,client_kind,
            project_id,thread_id,workspace_path,policy_json,expires_at_ms,revoked_at_ms,created_at_ms)
            SELECT ?1,credential_hash,user_id,organization_id,account_epoch,label,client_kind,
            project_id,thread_id,workspace_path,policy_json,expires_at_ms,?2,?2 FROM mcp_clients WHERE connection_id='connection-test'",
            rusqlite::params![format!("revoked-{index}"),now+index+1]).unwrap();
    }
    drop(guard);
    assert!(store
        .mcp_client_list("user-1", "org-1")
        .unwrap()
        .iter()
        .any(|client| client.connection_id == "connection-test"));
}
#[test]
fn checkout_alias_under_another_repository_cannot_split_write_leases() {
    let (store, _dir, path) = fixture();
    store.lock_connection().unwrap().execute("INSERT INTO repositories(id,user_id,name,origin,created_at,updated_at,path,base_branch)
        VALUES('repository-2','user-1','Alias','local',1,1,?1,'main')",[&path]).unwrap();
    store.lock_connection().unwrap().execute("INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
        VALUES('thread-2','repository-2','user-1','Alias',1,1,1,'main',?1)",[&path]).unwrap();
    assert!(store.mcp_client_create(registration(&path)).is_err());
}
