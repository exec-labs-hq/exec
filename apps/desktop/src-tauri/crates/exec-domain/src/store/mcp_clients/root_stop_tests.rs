use super::tests::{fixture, open, registration};
use std::sync::Arc;

#[tokio::test]
async fn console_stop_accepts_external_root_without_native_chat_or_pty() {
    let (store, dir, path) = fixture();
    let store = Arc::new(store);
    store.mcp_client_create(registration(&path)).unwrap();
    let session = store.open_external_session(open(&path)).unwrap();
    let root: String = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT root_worker_id FROM mcp_external_sessions WHERE session_id=?1",
            [&session.session_id],
            |r| r.get(0),
        )
        .unwrap();
    let runtime = Arc::new(crate::harness_host::runtime::HarnessHostRuntime::new(
        store.clone(),
        dir.path().join("artifacts"),
        None,
        "test".into(),
    ));
    let result = crate::orchestration::stop_worker(
        &crate::event_sink::NullEventSink,
        runtime,
        store.clone(),
        crate::pty::PtyManager::new(),
        "user-1".into(),
        root,
    )
    .await;
    assert!(
        result.is_ok(),
        "external root has no native process to confirm: {result:?}"
    );
    assert_eq!(
        store
            .mcp_client_active_session_count(
                &session.connection_id,
                chrono::Utc::now().timestamp_millis()
            )
            .unwrap(),
        0
    );
}
