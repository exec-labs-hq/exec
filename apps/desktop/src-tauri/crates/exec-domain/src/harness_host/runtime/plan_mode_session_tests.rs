//! A Plan-mode chat launches its agent with the committed plan folder.

use super::conversation_create::{provision_planning_environment, recover_planning_environment};
use super::*;

fn runtime_with_chat(worktree: &Path) -> Arc<HarnessHostRuntime> {
    let store = Arc::new(Store::open_in_memory().unwrap());
    let path = worktree.to_str().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "INSERT INTO users(id,email,updated_at,last_seen_at)
               VALUES('user-1','person@example.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','{path}','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-1','repo-1','user-1','Plan',1,1,1,'main','{path}');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
               VALUES('conversation-1','thread-1','user-1','Plan','codex','generated',1,1);"
        ))
        .unwrap();
    Arc::new(HarnessHostRuntime::new(
        store,
        worktree.join("artifacts"),
        None,
        "test".into(),
    ))
}

#[tokio::test]
async fn the_plan_chat_environment_points_at_the_committed_plan_folder() {
    let worktree = tempfile::tempdir().unwrap();
    let runtime = runtime_with_chat(worktree.path());

    let launched = provision_planning_environment(
        &runtime,
        "user-1",
        "thread-1",
        "conversation-1",
        "Make the websocket port follow the dev server.",
    )
    .await
    .unwrap();

    let directory = launched.directory;
    let folder = Path::new(&directory).file_name().unwrap().to_str().unwrap();
    assert!(
        folder.starts_with("EXE-1-make-the-websocket-port"),
        "{folder}"
    );
    assert!(directory.ends_with(&format!(".exec/plans/{folder}")));
    assert!(!directory.contains("/loops/"));
    assert!(Path::new(&directory).join("plan.md").is_file());
    assert!(worktree
        .path()
        .join(".agents/skills/exec-planner-guide/planning-driver.py")
        .is_file());
}

#[tokio::test]
async fn plan_mode_creates_no_loop_rows() {
    let worktree = tempfile::tempdir().unwrap();
    let runtime = runtime_with_chat(worktree.path());

    provision_planning_environment(
        &runtime,
        "user-1",
        "thread-1",
        "conversation-1",
        "Make the websocket port follow the dev server.",
    )
    .await
    .unwrap();

    let connection = runtime.store.lock_connection().unwrap();
    for table in ["loops", "runs", "run_jobs"] {
        let rows: i64 = connection
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(rows, 0, "{table}");
    }
}

#[tokio::test]
async fn a_resumed_plan_chat_keeps_its_folder_and_an_ordinary_chat_has_none() {
    let worktree = tempfile::tempdir().unwrap();
    let runtime = runtime_with_chat(worktree.path());
    let created = provision_planning_environment(
        &runtime,
        "user-1",
        "thread-1",
        "conversation-1",
        "Make the websocket port follow the dev server.",
    )
    .await
    .unwrap();

    let resumed = recover_planning_environment(&runtime, "user-1", "conversation-1")
        .await
        .unwrap();
    let ordinary = recover_planning_environment(&runtime, "user-1", "another-chat")
        .await
        .unwrap();

    assert_eq!(
        resumed.map(|environment| environment.directory),
        Some(created.directory)
    );
    assert!(ordinary.is_none());
}
