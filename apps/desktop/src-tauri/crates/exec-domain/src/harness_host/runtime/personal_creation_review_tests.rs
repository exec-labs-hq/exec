use super::*;

#[test]
fn identical_personal_creation_retry_survives_original_source_removal() {
    let f = fixture();
    let first = prepare(&f, "pi", None).unwrap();
    f.store
        .lock_connection()
        .unwrap()
        .execute("UPDATE threads SET deleted_at=1 WHERE id=?1", [&f.source])
        .unwrap();
    assert_eq!(prepare(&f, "pi", None).unwrap().id, first.id);
}

#[tokio::test]
async fn changed_personal_creation_is_a_typed_nonretryable_conflict() {
    let f = fixture();
    prepare(&f, "pi", None).unwrap();
    let runtime = Arc::new(HarnessHostRuntime::new(
        f.store.clone(),
        f.root.path().join("artifacts"),
        None,
        "test".into(),
    ));
    let error = create_personal_conversation(
        runtime,
        f.tasks,
        "user-1".into(),
        f.source,
        "codex".into(),
        None,
        CHAT.into(),
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "creation_request_conflict");
    assert!(!error.retryable);
}

#[tokio::test]
async fn ordinary_creation_cannot_add_a_connected_source_chat_to_personal_folder() {
    let f = fixture();
    prepare(&f, "pi", None).unwrap();
    let runtime = Arc::new(HarnessHostRuntime::new(
        f.store.clone(),
        f.root.path().join("artifacts"),
        None,
        "test".into(),
    ));
    let error = create_thread_conversation_with_id(
        runtime,
        f.tasks,
        "user-1".into(),
        CHAT.into(),
        "codex".into(),
        None,
        "Other chat".into(),
        Uuid::new_v4().to_string(),
        None,
        Some(UserMcpCaller::new(|| false)),
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "conversation_unavailable");
    let count: i64 = f
        .store
        .lock_connection()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM conversations", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 1);
}
