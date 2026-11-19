//! Personal creation validates native scope and immutable replay parameters before startup.

use super::*;
use crate::tasks::load_tasks_for_user;

const CHAT: &str = "ad735498-c874-45fe-bb85-8887866342e7";

#[path = "personal_configured_start_tests.rs"]
mod configured;
#[path = "personal_continuation_tests.rs"]
mod continuation;
#[path = "personal_creation_review_tests.rs"]
mod review;

struct Fixture {
    store: Arc<Store>,
    tasks: Arc<TaskService>,
    source: String,
    root: tempfile::TempDir,
}

fn fixture() -> Fixture {
    let root = tempfile::tempdir().unwrap();
    let store = Arc::new(Store::open_in_memory().unwrap());
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO users(id,email,updated_at,last_seen_at)
           VALUES('user-1','one@example.com',1,1),('user-2','two@example.com',1,1);",
        )
        .unwrap();
    let tasks = Arc::new(TaskService::new(root.path().join("tasks")).unwrap());
    let source = load_tasks_for_user(&tasks, &store, "user-1", None, 10)
        .unwrap()
        .scope_id;
    Fixture {
        store,
        tasks,
        source,
        root,
    }
}

fn prepare(
    f: &Fixture,
    harness: &str,
    model: Option<&str>,
) -> Result<ConversationBinding, LedgerError> {
    prepare_personal_binding(
        &f.store, &f.tasks, "user-1", &f.source, harness, model, CHAT,
    )
}

#[test]
fn personal_binding_is_isolated_atomic_and_reuses_immutable_creation_parameters() {
    let f = fixture();
    let first = prepare(&f, "pi", None).unwrap();
    assert_eq!(first.thread_id, CHAT);
    assert_ne!(first.thread_id, f.source);
    let scope = f
        .store
        .personal_task_thread("user-1", CHAT)
        .unwrap()
        .unwrap();
    assert!(f
        .tasks
        .resolve_execution_directory(&scope)
        .unwrap()
        .is_dir());
    f.store.lock_connection().unwrap().execute(
        "UPDATE conversations SET selected_model_id='provider-resolved-default',title='Changed by person' WHERE id=?1",
        [CHAT],
    ).unwrap();
    let replay = prepare(&f, "pi", None).unwrap();
    assert_eq!(replay.thread_id, first.thread_id);
    assert!(prepare(&f, "codex", None).is_err());
    assert!(prepare(&f, "pi", Some("changed-model")).is_err());
    let db = f.store.lock_connection().unwrap();
    let (chats, purpose, markers): (i64, String, i64) = db.query_row(
        "SELECT COUNT(*),purpose,(SELECT COUNT(*) FROM user_mcp_conversations) FROM conversations WHERE id=?1",
        [CHAT], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?)),
    ).unwrap();
    assert_eq!((chats, purpose.as_str(), markers), (1, "personal", 0));
}

#[test]
fn personal_creation_refuses_other_owners_and_non_task_sources_without_allocating() {
    let f = fixture();
    prepare(&f, "pi", None).unwrap();
    let other_source = load_tasks_for_user(&f.tasks, &f.store, "user-2", None, 10)
        .unwrap()
        .scope_id;
    assert!(prepare_personal_binding(
        &f.store,
        &f.tasks,
        "user-2",
        &other_source,
        "pi",
        None,
        CHAT,
    )
    .is_err());
    assert!(prepare_personal_binding(
        &f.store,
        &f.tasks,
        "user-2",
        &f.source,
        "pi",
        None,
        &Uuid::new_v4().to_string(),
    )
    .is_err());
    f.store.lock_connection().unwrap().execute_batch(
        "INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
           VALUES('repo','user-1','Exec','local','/tmp/repo','main',1,1);
         INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
           VALUES('project','repo','user-1','Project',1,1,1,'main','/tmp/repo');",
    ).unwrap();
    assert!(prepare_personal_binding(
        &f.store,
        &f.tasks,
        "user-1",
        "project",
        "pi",
        None,
        &Uuid::new_v4().to_string(),
    )
    .is_err());
    let count: i64 = f
        .store
        .lock_connection()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM conversations", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 1);
}

#[tokio::test]
async fn a_live_ambiguous_personal_retry_cannot_replace_the_process_capability() {
    let f = fixture();
    prepare(&f, "pi", None).unwrap();
    let now = chrono::Utc::now().timestamp_millis();
    let held = issue_interactive_capability(&f.store, "user-1", CHAT, CHAT, "Chat", now).unwrap();
    let runtime = Arc::new(HarnessHostRuntime::new(
        f.store.clone(),
        f.root.path().join("artifacts"),
        None,
        "test".into(),
    ));
    *runtime.state.lock().unwrap() = RuntimeState::Running {
        user_id: "user-1".into(),
        bridge: crate::harness_host::bridge::bridge_with_attached_session(CHAT),
    };
    let error = create_personal_conversation(
        runtime,
        f.tasks,
        "user-1".into(),
        f.source,
        "pi".into(),
        None,
        CHAT.into(),
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "harness_starting");
    assert!(f
        .store
        .verify_conversation_capability(&held, now)
        .unwrap()
        .is_some());
}

#[tokio::test]
async fn malformed_personal_request_identity_is_refused_before_provisioning() {
    let f = fixture();
    let runtime = Arc::new(HarnessHostRuntime::new(
        f.store.clone(),
        f.root.path().join("artifacts"),
        None,
        "test".into(),
    ));
    for id in ["../task", "AD735498-C874-45FE-BB85-8887866342E7"] {
        let error = create_personal_conversation(
            runtime.clone(),
            f.tasks.clone(),
            "user-1".into(),
            f.source.clone(),
            "pi".into(),
            None,
            id.into(),
        )
        .await
        .unwrap_err();
        assert_eq!(error.code, "invalid_request");
    }
    assert_eq!(
        std::fs::read_dir(f.root.path().join("tasks"))
            .unwrap()
            .count(),
        1
    );
}

#[path = "personal_startup_retry_tests.rs"]
mod startup_retry;
