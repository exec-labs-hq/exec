//! A Plan-mode chat launches its agent with the committed plan folder.

use super::conversation_create::attach_control_run_identity;
use super::*;
use crate::orchestration::delegation::WorkerDelegationEnvironment as DomainDelegationEnvironment;

fn environment() -> DomainDelegationEnvironment {
    DomainDelegationEnvironment {
        capability: "capability".into(),
        daemon_endpoint: "/tmp/execd.sock".into(),
        execctl_directory: None,
        run_dir: None,
        run_id: None,
        planning_directory: None,
        worker_id: None,
        generation: None,
        worker: None,
    }
}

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

    let launched = attach_control_run_identity(
        &runtime,
        "user-1",
        "thread-1",
        "conversation-1",
        "Make the websocket port follow the dev server port",
        Some("Make the websocket port follow the dev server."),
        environment(),
    )
    .await
    .unwrap();

    let directory = launched.planning_directory.expect("planning directory");
    let folder = Path::new(&directory).file_name().unwrap().to_str().unwrap();
    assert!(
        folder.starts_with("EXE-1-make-the-websocket-port"),
        "{folder}"
    );
    assert!(directory.ends_with(&format!(".exec/plans/{folder}")));
    assert!(!directory.contains("/goals/"));
    assert!(Path::new(&directory).join("plan.md").is_file());
    assert!(worktree
        .path()
        .join(".agents/skills/exec-planning/planning-driver.py")
        .is_file());
}

#[tokio::test]
async fn an_ordinary_chat_environment_has_no_planning_directory() {
    let worktree = tempfile::tempdir().unwrap();
    let runtime = runtime_with_chat(worktree.path());

    let launched = attach_control_run_identity(
        &runtime,
        "user-1",
        "thread-1",
        "conversation-1",
        "Just a chat",
        None,
        environment(),
    )
    .await
    .unwrap();

    assert_eq!(launched.planning_directory, None);
    assert!(!worktree.path().join(".exec/plans").exists());
}
