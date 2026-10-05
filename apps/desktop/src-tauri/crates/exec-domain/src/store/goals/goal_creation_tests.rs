use crate::goal::GoalSlug;
use crate::store::goals::{CreateGoal, GoalOrigin};
use crate::store::Store;

fn fixture(worktree_path: &str) -> Store {
    let store = Store::open_in_memory().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','person@example.test',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
             VALUES('repo-1','user-1','Exec','local','/repo','main',1,1);
             INSERT INTO threads(
               id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path
             ) VALUES('thread-1','repo-1','user-1','Thread',1,1,1,'main','{worktree_path}');"
        ))
        .unwrap();
    store
}

#[test]
fn artifact_failure_rolls_back_an_unstarted_goal_definition() {
    let store = fixture("/dev/null");
    let error = store
        .create_goal_with_artifacts(&CreateGoal {
            id: "goal-1",
            user_id: "user-1",
            organization_id: "",
            repository_id: "repo-1",
            slug: &GoalSlug::parse("durable-goal").unwrap(),
            title: "Durable Goal",
            objective: "Keep the definition on disk before making it visible.",
            origin: GoalOrigin::Chat,
            now_ms: 1,
        })
        .unwrap_err();
    let count: i64 = store
        .lock_connection()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM goals", [], |row| row.get(0))
        .unwrap();

    assert_eq!(error, "Goal artifacts are unavailable.");
    assert_eq!(count, 0);
}
