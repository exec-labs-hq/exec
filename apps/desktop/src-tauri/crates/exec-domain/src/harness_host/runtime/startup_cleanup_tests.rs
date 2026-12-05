//! A native session is reclaimed when its ready response cannot become a valid durable binding.
use super::*;
use std::sync::atomic::Ordering;

fn ready(harness: &str, path: &str) -> SessionReadyResult {
    serde_json::from_value(serde_json::json!({"op":"session.ready","reused":false,
        "binding":{"sessionId":"chat","threadId":"thread","harnessId":harness,"nativeSessionId":"native",
            "modelId":"model","worktreePath":path,"adapterVersion":"test","bindingGeneration":1,"phase":"ready"},
        "capabilities":{"authentication":"both","modelSelection":"new_session","commandDiscovery":"dynamic",
            "executableCommands":true,"approvals":"native_interactive","persistentSessions":true,"interrupt":true,
            "questions":true,"pluginsOrExtensions":true,"terminalAssistantContract":"required","nativeReconciliation":"full"},
        "models":[],"commands":[]
    })).unwrap()
}

async fn failed_start(fault: &str) {
    let root = tempfile::tempdir().unwrap();
    let store = Arc::new(Store::open_in_memory().unwrap());
    {
        let mut db = store.lock_connection().unwrap();
        db.execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user','one@example.com',1,1);",
    )
    .unwrap();
        db.execute(
        "INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
            VALUES('repo','user','Exec','local',?1,'main',1,1)",
        [root.path().to_str().unwrap()],
    )
    .unwrap();
        db.execute("INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
            VALUES('thread','repo','user','Project',1,1,1,'main',?1)",[root.path().to_str().unwrap()]).unwrap();
        if fault == "binding-write" {
            db.execute_batch(
                "CREATE TRIGGER fail_bind BEFORE UPDATE OF native_session_id ON conversations
                BEGIN SELECT RAISE(FAIL,'bind unavailable'); END;",
            )
            .unwrap();
        }
        if fault == "scope-read" {
            let deny_once = std::sync::atomic::AtomicBool::new(true);
            db.authorizer(Some(
                move |context: rusqlite::hooks::AuthContext<'_>| match context.action {
                    rusqlite::hooks::AuthAction::Read {
                        table_name: "orchestration_workers",
                        column_name: "path",
                    } if deny_once.swap(false, Ordering::SeqCst) => {
                        rusqlite::hooks::Authorization::Deny
                    }
                    _ => rusqlite::hooks::Authorization::Allow,
                },
            ))
            .unwrap();
        }
    }
    let (bridge, requests) = crate::harness_host::bridge::scripted_ready_bridge(ready(
        if fault == "wrong-harness" {
            "pi"
        } else {
            "codex"
        },
        root.path().to_str().unwrap(),
    ));
    let runtime = Arc::new(HarnessHostRuntime::new(
        store.clone(),
        root.path().join("artifacts"),
        None,
        "test".into(),
    ));
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user".into(),
        bridge,
    };
    let tasks = Arc::new(TaskService::new(root.path().join("tasks")).unwrap());
    let error = create_thread_conversation_with_id(
        runtime.clone(),
        tasks,
        "user".into(),
        "thread".into(),
        "codex".into(),
        None,
        "Chat".into(),
        "chat".into(),
        None,
        None,
    )
    .await
    .unwrap_err();
    assert!(!error.code.is_empty());
    assert_eq!(
        requests.load(Ordering::SeqCst),
        if fault == "scope-read" { 0 } else { 2 },
        "ready session must be closed after {fault}"
    );
    assert!(runtime.current_session_ids("user").unwrap().is_empty());
    let db = store.lock_connection().unwrap();
    let (state,phase):(String,String)=db.query_row("SELECT c.state,r.phase FROM conversations c JOIN runs r ON r.parent_conversation_id=c.id WHERE c.id='chat'",[],|row| Ok((row.get(0)?,row.get(1)?))).unwrap();
    assert_eq!((state.as_str(), phase.as_str()), ("failed", "settled"));
}

#[tokio::test]
async fn malformed_ready_binding_closes_native_session_and_settles_control_root() {
    failed_start("wrong-harness").await;
}

#[tokio::test]
async fn failed_binding_write_closes_native_session_and_settles_control_root() {
    failed_start("binding-write").await;
}

#[tokio::test]
async fn post_grant_scope_failure_settles_root_without_starting_native_session() {
    failed_start("scope-read").await;
}
