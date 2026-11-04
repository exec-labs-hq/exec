//! A caller-owned project chat identity replays the initial creation request.

use super::*;

const CHAT: &str = "ad735498-c874-45fe-bb85-8887866342e7";

struct Fixture {
    runtime: Arc<HarnessHostRuntime>,
    tasks: Arc<TaskService>,
    worktree: tempfile::TempDir,
}

fn fixture() -> Fixture {
    let worktree = tempfile::tempdir().unwrap();
    let store = Arc::new(Store::open_in_memory().unwrap());
    let db = store.lock_connection().unwrap();
    db.execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at)
        VALUES('user-1','one@example.com',1,1),('user-2','two@example.com',1,1);",
    )
    .unwrap();
    db.execute(
        "INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
        VALUES('repo','user-1','Exec','local',?1,'main',1,1)",
        [worktree.path().to_str().unwrap()],
    )
    .unwrap();
    for (id, branch) in [("thread-1", "main"), ("thread-2", "other")] {
        db.execute("INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
            VALUES(?1,'repo','user-1','Project',1,1,1,?2,?3)", rusqlite::params![id,branch,worktree.path().to_str().unwrap()]).unwrap();
    }
    drop(db);
    let runtime = Arc::new(HarnessHostRuntime::new(
        store,
        worktree.path().join("artifacts"),
        None,
        "test".into(),
    ));
    let tasks = Arc::new(TaskService::new(worktree.path().join("tasks")).unwrap());
    Fixture {
        runtime,
        tasks,
        worktree,
    }
}

async fn create(
    f: &Fixture,
    thread: &str,
    harness: &str,
    model: Option<&str>,
    planning: Option<&str>,
) -> ServiceError {
    operations::session_lifecycle::harness_session_create(
        f.runtime.clone(),
        f.tasks.clone(),
        "user-1".into(),
        thread.into(),
        harness.into(),
        model.map(str::to_string),
        CHAT.into(),
        planning.map(str::to_string),
        Some(UserMcpCaller::new(|| false)),
    )
    .await
    .expect_err("expired caller prevents all process starts")
}

#[tokio::test]
async fn project_creation_replays_identical_request_and_refuses_changed_parameters() {
    let f = fixture();
    assert_eq!(
        create(&f, "thread-1", "codex", None, None).await.code,
        "not_allowed"
    );
    f.runtime.store.lock_connection().unwrap().execute(
        "UPDATE conversations SET selected_model_id='bound-default',title='Changed title' WHERE id=?1", [CHAT],
    ).unwrap();
    assert_eq!(
        create(&f, "thread-1", "codex", None, None).await.code,
        "not_allowed",
        "identical request reuses its durable binding before startup"
    );
    for (thread, harness, model, plan) in [
        ("thread-2", "codex", None, None),
        ("thread-1", "pi", None, None),
        ("thread-1", "codex", Some("different-model"), None),
        ("thread-1", "codex", None, Some("Plan a change")),
    ] {
        let error = create(&f, thread, harness, model, plan).await;
        assert_eq!(error.code, "creation_request_conflict");
        assert!(!error.retryable);
    }
    let count: i64 = f
        .runtime
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM conversations WHERE id=?1",
            [CHAT],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
}

#[tokio::test]
async fn project_creation_retry_recovers_the_same_plan_folder_without_provisioning_again() {
    let f = fixture();
    let plan = Some("Plan OAuth support");
    assert_eq!(
        create(&f, "thread-1", "codex", None, plan).await.code,
        "not_allowed"
    );
    let artifacts = f
        .runtime
        .store
        .plan_session_artifacts("user-1", CHAT)
        .unwrap()
        .unwrap();
    let document = Path::new(&artifacts.directory).join("plan.md");
    std::fs::write(&document, "person's existing plan").unwrap();
    assert_eq!(
        create(&f, "thread-1", "codex", None, plan).await.code,
        "not_allowed"
    );
    assert_eq!(
        std::fs::read_to_string(document).unwrap(),
        "person's existing plan"
    );
    assert_eq!(
        f.runtime
            .store
            .plan_session_artifacts("user-1", CHAT)
            .unwrap()
            .unwrap()
            .directory,
        artifacts.directory
    );
    assert!(f.worktree.path().exists());
}

#[tokio::test]
async fn project_creation_lost_response_retry_reuses_live_binding_without_rotating_secret() {
    let f = fixture();
    assert_eq!(
        create(&f, "thread-1", "codex", None, None).await.code,
        "not_allowed"
    );
    let now = chrono::Utc::now().timestamp_millis();
    let held =
        issue_interactive_capability(&f.runtime.store, "user-1", "thread-1", CHAT, "Chat", now)
            .unwrap();
    f.runtime
        .store
        .bind_native_session(BindNativeSession {
            user_id: "user-1",
            conversation_id: CHAT,
            native_session_id: Some("native"),
            selected_model_id: Some("bound-default"),
            adapter_version: Some("test"),
            binding_generation: 1,
            terminal_assistant_contract: "required",
            native_reconciliation: "full",
            now: 1,
        })
        .unwrap();
    let ready:SessionReadyResult=serde_json::from_value(serde_json::json!({"op":"session.ready","reused":true,
        "binding":{"sessionId":CHAT,"threadId":"thread-1","harnessId":"codex","nativeSessionId":"native",
            "modelId":"bound-default","worktreePath":f.worktree.path().to_str().unwrap(),"adapterVersion":"test","bindingGeneration":1,"phase":"ready"},
        "capabilities":{"authentication":"both","modelSelection":"new_session","commandDiscovery":"dynamic",
            "executableCommands":true,"approvals":"native_interactive","persistentSessions":true,"interrupt":true,
            "questions":true,"pluginsOrExtensions":true,"terminalAssistantContract":"required","nativeReconciliation":"full"},
        "models":[],"commands":[]
    })).unwrap();
    let (bridge, requests) = crate::harness_host::bridge::scripted_ready_bridge(ready);
    *f.runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge,
    };
    let replay = operations::session_lifecycle::harness_session_create(
        f.runtime.clone(),
        f.tasks,
        "user-1".into(),
        "thread-1".into(),
        "codex".into(),
        None,
        CHAT.into(),
        None,
        Some(UserMcpCaller::new(|| true)),
    )
    .await
    .unwrap();
    assert!(replay.reused);
    assert_eq!(requests.load(std::sync::atomic::Ordering::SeqCst), 1);
    assert!(f
        .runtime
        .store
        .verify_conversation_capability(&held, now)
        .unwrap()
        .is_some());
}

#[path = "conversation_retry_recovery_tests.rs"]
mod conversation_retry_recovery_tests;
