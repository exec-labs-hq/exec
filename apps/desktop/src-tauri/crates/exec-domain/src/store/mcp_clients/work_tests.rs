use super::tests::{fixture, open, registration};

#[test]
fn actual_native_work_prevents_early_external_run_settlement() {
    let (store, _dir, path) = fixture();
    store.mcp_client_create(registration(&path)).unwrap();
    let session = store.open_external_session(open(&path)).unwrap();
    let now = chrono::Utc::now().timestamp_millis();
    let receipt = store
        .retain_external_mcp_work(&session.session_id, "native-original", "user-1", 1, now)
        .unwrap();
    store
        .mcp_client_revoke("user-1", "org-1", &session.connection_id, now + 1)
        .unwrap();
    assert_eq!(
        store.settle_closed_external_runs(now + 2).unwrap(),
        0,
        "actual native operation still owns work"
    );
    assert!(store
        .finish_external_mcp_work(&receipt, "native-foreign", "user-1", now + 3)
        .is_err());
    assert!(store
        .finish_external_mcp_work(&receipt, "native-original", "other-user", now + 3)
        .is_err());
    store
        .finish_external_mcp_work(&receipt, "native-original", "user-1", now + 4)
        .unwrap();
    store
        .finish_external_mcp_work(&receipt, "native-original", "user-1", now + 5)
        .unwrap();
    assert_eq!(store.settle_closed_external_runs(now + 6).unwrap(), 1);
}
#[test]
fn lost_native_owner_keeps_uncertain_work_visible_to_the_person() {
    let (store, _dir, path) = fixture();
    store.mcp_client_create(registration(&path)).unwrap();
    let session = store.open_external_session(open(&path)).unwrap();
    let now = chrono::Utc::now().timestamp_millis();
    store
        .retain_external_mcp_work(&session.session_id, "native-original", "user-1", 1, now)
        .unwrap();
    assert_eq!(
        store
            .mark_external_mcp_work_owner_lost("native-original", now + 1)
            .unwrap(),
        1
    );
    store
        .close_external_session(&session.session_id, now + 2)
        .unwrap();
    assert_eq!(store.settle_closed_external_runs(now + 3).unwrap(), 0);
    let phase: String = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT phase FROM runs WHERE id=?1",
            [session.run_id.unwrap()],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(phase, "needs_human");
    assert_eq!(
        store.active_orchestrations("user-1", now + 3).unwrap()[0]
            .external_connection_state
            .as_deref(),
        Some("needs_attention")
    );
}

#[test]
fn completed_receipts_follow_retention_and_pending_receipts_keep_their_owner() {
    let (store, _dir, path) = fixture();
    store.mcp_client_create(registration(&path)).unwrap();
    let session = store.open_external_session(open(&path)).unwrap();
    let now = chrono::Utc::now().timestamp_millis();
    let receipt = store
        .retain_external_mcp_work(&session.session_id, "native-original", "user-1", 1, now)
        .unwrap();
    assert!(store
        .lock_connection()
        .unwrap()
        .execute(
            "DELETE FROM mcp_clients WHERE connection_id=?1",
            [&session.connection_id]
        )
        .is_err());
    store
        .finish_external_mcp_work(&receipt, "native-original", "user-1", now + 1)
        .unwrap();
    assert!(store
        .lock_connection()
        .unwrap()
        .execute(
            "DELETE FROM mcp_clients WHERE connection_id=?1",
            [&session.connection_id]
        )
        .is_ok());
}
