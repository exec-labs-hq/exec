use std::fs;
use std::path::PathBuf;

use crate::store::Store;

use super::super::conversation_tracking::TrackedConversationGoal;

const NOW: i64 = 1_700_000_000_000;

fn fixture() -> (Store, PathBuf) {
    let worktree = std::env::temp_dir().join(format!("exec-track-goal-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&worktree).unwrap();
    let store = Store::open_in_memory().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at) VALUES('repo-1','user-1','Exec','local','{path}','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('thread-1','repo-1','user-1','Retry boundary',1,1,1,'feature/retry','{path}');
             INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,created_at,updated_at) VALUES('parent-1','thread-1','user-1','Inspect retries','codex','generated',1,1);
             INSERT INTO conversation_items(id,conversation_id,user_id,sequence,source,kind,content_origin,text_content,created_at) VALUES('item-1','parent-1','user-1',1,'user','user_message','human_provided','Inspect the retry boundary.',1);",
            path = worktree.display()
        ))
        .unwrap();
    (store, worktree)
}

#[test]
fn tracking_a_conversation_writes_its_goal_brief_before_returning() {
    let (store, worktree) = fixture();
    let first: TrackedConversationGoal = store
        .track_conversation_goal("user-1", "parent-1", NOW)
        .unwrap();
    let second = store
        .track_conversation_goal("user-1", "parent-1", NOW + 1)
        .unwrap();
    let run_count: i64 = store
        .lock_connection()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM runs", [], |row| row.get(0))
        .unwrap();

    assert!(first.created);
    assert!(!second.created);
    assert_eq!(first.goal.id, second.goal.id);
    assert_eq!(first.goal.slug.as_str(), "inspect-the-retry-boundary");
    assert_eq!(run_count, 0);
    assert_eq!(
        fs::read_to_string(worktree.join(".exec/goals/inspect-the-retry-boundary/brief.md")).unwrap(),
        "<!-- exec-goal-brief:v1 -->\n# Inspect the retry boundary.\n\n## Objective\n\nInspect the retry boundary.\n"
    );
    let _ = fs::remove_dir_all(worktree);
}

#[test]
fn tracking_refuses_a_conversation_without_a_person_authored_objective() {
    let (store, worktree) = fixture();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "DELETE FROM conversation_items WHERE conversation_id='parent-1'",
            [],
        )
        .unwrap();

    let error = store
        .track_conversation_goal("user-1", "parent-1", NOW)
        .unwrap_err();
    let goal_count: i64 = store
        .lock_connection()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM goals", [], |row| row.get(0))
        .unwrap();

    assert_eq!(error, "Conversation is unavailable.");
    assert_eq!(goal_count, 0);
    let _ = fs::remove_dir_all(worktree);
}

#[test]
fn tracking_rolls_back_when_the_goal_brief_cannot_be_materialized() {
    let (store, worktree) = fixture();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE threads SET worktree_path='/dev/null' WHERE id='thread-1'",
            [],
        )
        .unwrap();

    let error = store
        .track_conversation_goal("user-1", "parent-1", NOW)
        .unwrap_err();
    let goal_count: i64 = store
        .lock_connection()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM goals", [], |row| row.get(0))
        .unwrap();

    assert_eq!(error, "Goal artifacts are unavailable.");
    assert_eq!(goal_count, 0);
    let _ = fs::remove_dir_all(worktree);
}
