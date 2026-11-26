//! A Plan-mode chat launches its agent with the committed plan folder.

use super::conversation_create::{provision_planning_environment, recover_planning_environment};
use super::conversation_planning::recover_loop_planning_environment;
use super::*;

#[path = "plan_approval_send_tests.rs"]
mod approval_send;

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

#[tokio::test]
async fn a_resumed_loop_pursuit_chain_inherits_the_root_planning_folder_and_publishes_guide() {
    let worktree = tempfile::tempdir().unwrap();
    let runtime = runtime_with_chat(worktree.path());
    let created = provision_planning_environment(
        &runtime,
        "user-1",
        "thread-1",
        "conversation-1",
        "Stabilize flaky loop scheduling.",
    )
    .await
    .unwrap();

    runtime
        .store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at)
               VALUES('conversation-2','thread-1','user-1','Run 2','codex','generated',2,2),
                     ('conversation-3','thread-1','user-1','Run 3','codex','generated',3,3);
             INSERT INTO loops(id,user_id,organization_id,repository_id,slug,name,goal,schedule_json,
                               schedule_state,time_limit_seconds,plan_policy,created_at_ms,updated_at_ms)
               VALUES('loop-1','user-1','','repo-1','stabilize','Stabilize','Fix flakes',NULL,NULL,1800,'agent',1,1);
             INSERT INTO runs(id,loop_id,loop_version,user_id,organization_id,repository_id,attempt_no,trigger,
                              thread_id,parent_conversation_id,phase,outcome,brief_snapshot,max_run_seconds,
                              report_timestamp_ms,created_at_ms,updated_at_ms,pursuit_id,resumes_pursuit_id)
               VALUES('run-1','loop-1',1,'user-1','','repo-1',1,'manual','thread-1','conversation-1','settled','failed','b',1800,1,1,1,'pursuit-1',NULL),
                     ('run-2','loop-1',1,'user-1','','repo-1',2,'manual','thread-1','conversation-2','settled','failed','b',1800,2,2,2,'pursuit-2','pursuit-1'),
                     ('run-3','loop-1',1,'user-1','','repo-1',3,'manual','thread-1','conversation-3','running',NULL,'b',1800,3,3,3,'pursuit-3','pursuit-2');",
        )
        .unwrap();
    std::fs::remove_dir_all(worktree.path().join(".agents")).ok();

    let inherited = recover_loop_planning_environment(&runtime, "user-1", "thread-1", "run-3")
        .await
        .unwrap()
        .expect("3rd-hop resumed pursuit must inherit root plan folder");
    assert_eq!(inherited.directory, created.directory);
    assert!(
        worktree
            .path()
            .join(".agents/skills/exec-planner-guide/SKILL.md")
            .is_file(),
        "planner guide must be republished for resumed pursuit worktree"
    );
    let wrong_owner = recover_loop_planning_environment(&runtime, "user-2", "thread-1", "run-3")
        .await
        .unwrap();
    assert!(wrong_owner.is_none());
}
