use super::*;

#[test]
fn update_conversation_engine_switches_in_place_and_preserves_history() {
    let store = crate::store::tests::store_with_conversation();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET native_session_id='native-1', adapter_version='v1', \
               state='ready', binding_generation=1 WHERE id='conversation-1'",
            [],
        )
        .unwrap();
    store
        .append_item(AppendItem {
            id: "msg-1",
            conversation_id: "conversation-1",
            user_id: "user-1",
            source: ItemSource::User,
            kind: ItemKind::UserMessage,
            native_event_id: None,
            turn_id: None,
            parent_item_id: None,
            content_origin: ContentOrigin::HumanProvided,
            rights_basis: "user_authored",
            text_content: Some("Keep this message"),
            payload_json: None,
            now: 10,
        })
        .unwrap();

    let updated = store
        .update_conversation_engine("user-1", "conversation-1", "copilot", Some("gpt-5"), 20)
        .unwrap();

    assert_eq!(updated.id, "conversation-1");
    assert_eq!(updated.harness_id, "copilot");
    assert_eq!(updated.selected_model_id.as_deref(), Some("gpt-5"));
    assert!(updated.native_session_id.is_none());
    assert!(updated.adapter_version.is_none());
    assert_eq!(updated.state, "idle");
    assert_eq!(updated.last_sequence, 2);

    let generation: i64 = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT binding_generation FROM conversations WHERE id='conversation-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(generation, 2);

    let items = store
        .conversation_timeline("user-1", "conversation-1", 0, 10)
        .unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0].id, "msg-1");
    assert_eq!(items[0].text_content.as_deref(), Some("Keep this message"));
    assert_eq!(items[1].sequence, 2);
    assert_eq!(items[1].source, "host");
    assert_eq!(items[1].kind, "state");
    assert_eq!(items[1].content_origin, "system_generated");
    let payload: serde_json::Value =
        serde_json::from_str(items[1].payload_json.as_deref().unwrap()).unwrap();
    assert_eq!(payload["kind"], "engine_changed");
    assert_eq!(payload["harnessId"], "copilot");
    assert_eq!(payload["modelId"], "gpt-5");
    assert_eq!(payload["contextSequence"], 1);

    // Repeating the exact same harness + model is a no-op.
    let noop = store
        .update_conversation_engine("user-1", "conversation-1", "copilot", Some("gpt-5"), 30)
        .unwrap();
    assert_eq!(noop.last_sequence, 2);
}

#[test]
fn update_conversation_engine_rejects_foreign_archived_deleted_and_personal_conversations() {
    let store = crate::store::tests::store_with_conversation();
    assert!(matches!(
        store.update_conversation_engine("other-user", "conversation-1", "copilot", None, 20),
        Err(LedgerError::UnknownConversation)
    ));

    // Archived conversation is rejected.
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET archived_at = 5 WHERE id = 'conversation-1'",
            [],
        )
        .unwrap();
    assert!(matches!(
        store.update_conversation_engine("user-1", "conversation-1", "copilot", None, 20),
        Err(LedgerError::UnknownConversation)
    ));

    // Deleted conversation is rejected.
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET archived_at = NULL, deleted_at = 5 WHERE id = 'conversation-1'",
            [],
        )
        .unwrap();
    assert!(matches!(
        store.update_conversation_engine("user-1", "conversation-1", "copilot", None, 20),
        Err(LedgerError::UnknownConversation)
    ));

    // Personal-bot conversation is rejected.
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "UPDATE conversations SET deleted_at = NULL, purpose = 'personal' WHERE id = 'conversation-1';
             UPDATE threads SET kind = 'task', repository_id = NULL, branch = '' WHERE id = 'thread-1';",
        )
        .unwrap();
    assert!(matches!(
        store.update_conversation_engine("user-1", "conversation-1", "copilot", None, 20),
        Err(LedgerError::UnknownConversation)
    ));
}

#[test]
fn update_conversation_engine_rejects_loop_threads_and_delegated_workers() {
    // 1. Loop thread is rejected.
    let store = crate::store::tests::store_with_conversation();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "PRAGMA foreign_keys = OFF;
             UPDATE threads SET loop_id = 'loop-1' WHERE id = 'thread-1';
             PRAGMA foreign_keys = ON;",
        )
        .unwrap();
    assert!(matches!(
        store.update_conversation_engine("user-1", "conversation-1", "copilot", None, 20),
        Err(LedgerError::UnknownConversation)
    ));

    // 2. Delegated worker conversation is rejected.
    let store = crate::store::tests::store_with_conversation();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO runs(id, user_id, repository_id, attempt_no, trigger, thread_id, \
               parent_conversation_id, phase, brief_snapshot, max_run_seconds, report_timestamp_ms, \
               created_at_ms, updated_at_ms) \
             VALUES('run-1', 'user-1', 'repository-1', 1, 'chat', 'thread-1', 'conversation-1', \
               'running', 'brief', 300, 1, 1, 1);
             INSERT INTO orchestration_workers(id, run_id, role_id, role_name, planner, \
               mutation_capability, title, task, state, current_generation, created_at_ms, \
               updated_at_ms, parent_worker_id, role) \
             VALUES('root-w', 'run-1', 'orch', 'Orch', 0, 'mutating', 'Root', 'Root', 'active', \
               1, 1, 1, NULL, 'orchestrator');
             INSERT INTO orchestration_workers(id, run_id, role_id, role_name, planner, \
               mutation_capability, title, task, state, current_generation, created_at_ms, \
               updated_at_ms, parent_worker_id, role) \
             VALUES('child-w', 'run-1', 'worker', 'Worker', 0, 'read_only', 'Child', 'Child', \
               'active', 1, 1, 1, 'root-w', 'worker');
             INSERT INTO conversations(id, thread_id, user_id, title, harness_id, state, \
               created_at, updated_at) \
             VALUES('worker-conv', 'thread-1', 'user-1', 'Worker Chat', 'codex', 'idle', 1, 1);
             INSERT INTO orchestration_worker_attempts(worker_id, generation, candidate_position, \
               interface_mode, harness_id, child_conversation_id, state, may_have_mutated, \
               started_at_ms) \
             VALUES('child-w', 1, 0, 'managed', 'codex', 'worker-conv', 'running', 0, 1);",
        )
        .unwrap();
    assert!(matches!(
        store.update_conversation_engine("user-1", "worker-conv", "copilot", None, 20),
        Err(LedgerError::UnknownConversation)
    ));

    // 3. Non-chat run parent conversation is rejected.
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET trigger = 'schedule' WHERE id = 'run-1'",
            [],
        )
        .unwrap();
    assert!(matches!(
        store.update_conversation_engine("user-1", "conversation-1", "copilot", None, 20),
        Err(LedgerError::UnknownConversation)
    ));
}
