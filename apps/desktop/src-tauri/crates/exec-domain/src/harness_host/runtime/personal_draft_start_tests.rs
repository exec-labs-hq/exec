use super::*;

#[tokio::test]
async fn start_if_unstarted_recognizes_engine_switched_project_conversation() {
    let directory = tempfile::tempdir().unwrap();
    let worktree = directory.path().join("repo");
    std::fs::create_dir_all(&worktree).unwrap();
    let store = Arc::new(crate::store::tests::store_with_conversation());
    store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "UPDATE threads SET worktree_path='{}' WHERE id='thread-1';
             UPDATE conversations SET native_session_id=NULL, adapter_version=NULL, \
               state='idle', harness_id='copilot', selected_model_id='chosen', \
               binding_generation=2, last_sequence=1 WHERE id='conversation-1';
             INSERT INTO conversation_items(id, conversation_id, user_id, sequence, source, kind, \
               content_origin, rights_basis, payload_json, created_at) \
               VALUES('eng-1', 'conversation-1', 'user-1', 1, 'host', 'state', \
               'system_generated', 'system_generated', \
               '{{\"kind\":\"engine_changed\",\"harnessId\":\"copilot\",\"modelId\":\"chosen\",\"contextSequence\":0}}', 2);",
            worktree.display()
        ))
        .unwrap();
    let runtime = Arc::new(HarnessHostRuntime::new(
        store.clone(),
        directory.path().join("artifacts"),
        None,
        "test".into(),
    ));
    let tasks = Arc::new(TaskService::new(directory.path().join("tasks")).unwrap());
    let ready: SessionReadyResult = serde_json::from_value(serde_json::json!({
        "op":"session.ready","reused":false,
        "binding":{"sessionId":"conversation-1","threadId":"thread-1","harnessId":"copilot",
            "nativeSessionId":"native-2","modelId":"chosen","worktreePath":worktree.display().to_string(),
            "adapterVersion":"test","bindingGeneration":2,"phase":"ready"},
        "capabilities":{"authentication":"both","modelSelection":"new_session","commandDiscovery":"dynamic",
            "executableCommands":true,"approvals":"native_interactive","persistentSessions":true,"interrupt":true,
            "questions":true,"pluginsOrExtensions":true,"terminalAssistantContract":"required","nativeReconciliation":"full"},
        "models":[],"commands":[]
    }))
    .unwrap();
    let (bridge, count) = crate::harness_host::bridge::scripted_response_bridge(vec![Ok(
        HarnessResponse::SessionReadyResult(ready),
    )]);
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge,
    };
    let binding = store
        .active_conversation_binding("user-1", "conversation-1")
        .unwrap()
        .unwrap();
    let started = start_if_unstarted(
        runtime,
        tasks,
        "user-1".into(),
        "conversation-1".into(),
        &binding,
        None,
    )
    .await
    .unwrap();
    let started = started.expect("engine-switched project conversation must lazily start");
    assert_eq!(started.binding.harness_id.0, "copilot");
    assert_eq!(
        started.binding.native_session_id.as_deref(),
        Some("native-2")
    );
    assert_eq!(count.load(std::sync::atomic::Ordering::SeqCst), 1);
}

#[tokio::test]
async fn start_if_unstarted_preserves_unapproved_plan_without_allocating_control_run() {
    let directory = tempfile::tempdir().unwrap();
    let worktree = directory.path().join("repo");
    std::fs::create_dir_all(&worktree).unwrap();
    let store = Arc::new(crate::store::tests::store_with_conversation());
    store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "UPDATE repositories SET path='{0}' WHERE id='repository-1';
             UPDATE threads SET worktree_path='{0}' WHERE id='thread-1';",
            worktree.display()
        ))
        .unwrap();
    store
        .provision_plan_for_chat("user-1", "thread-1", "conversation-1", "Plan migration")
        .unwrap();
    store
        .update_conversation_engine("user-1", "conversation-1", "claude_code", None, 2)
        .unwrap();
    let runtime = Arc::new(HarnessHostRuntime::new(
        store.clone(),
        directory.path().join("artifacts"),
        None,
        "test".into(),
    ));
    let tasks = Arc::new(TaskService::new(directory.path().join("tasks")).unwrap());
    let ready: SessionReadyResult = serde_json::from_value(serde_json::json!({
        "op":"session.ready","reused":false,
        "binding":{"sessionId":"conversation-1","threadId":"thread-1","harnessId":"claude_code",
            "nativeSessionId":"native-plan-2","modelId":null,"worktreePath":worktree.display().to_string(),
            "adapterVersion":"test","bindingGeneration":2,"phase":"ready"},
        "capabilities":{"authentication":"both","modelSelection":"new_session","commandDiscovery":"dynamic",
            "executableCommands":true,"approvals":"native_interactive","persistentSessions":true,"interrupt":true,
            "questions":true,"pluginsOrExtensions":true,"terminalAssistantContract":"required","nativeReconciliation":"full"},
        "models":[],"commands":[]
    }))
    .unwrap();
    let (bridge, count) = crate::harness_host::bridge::scripted_response_bridge(vec![Ok(
        HarnessResponse::SessionReadyResult(ready),
    )]);
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge,
    };
    let binding = store
        .active_conversation_binding("user-1", "conversation-1")
        .unwrap()
        .unwrap();
    let started = start_if_unstarted(
        runtime,
        tasks,
        "user-1".into(),
        "conversation-1".into(),
        &binding,
        None,
    )
    .await
    .unwrap();
    assert!(started.is_some());
    assert_eq!(count.load(std::sync::atomic::Ordering::SeqCst), 1);
    assert!(
        store
            .control_run_for_conversation("user-1", "thread-1", "conversation-1")
            .unwrap()
            .is_none(),
        "an unapproved plan conversation must not allocate a control run on lazy engine start"
    );
}
