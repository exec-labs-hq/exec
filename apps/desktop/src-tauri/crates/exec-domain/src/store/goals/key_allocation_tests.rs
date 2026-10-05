//! New Goal keys follow the local Goal sequence and ignore plan folders.

use std::fs;

use super::allocate_goal_key;
use crate::store::Store;

fn store_with(repository: &std::path::Path, worktree: &std::path::Path) -> Store {
    let store = Store::open_in_memory().unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute_batch(&format!(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','a@example.com',1,1);
             INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
               VALUES('repo-1','user-1','Exec','local','{}','main',1,1);
             INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
               VALUES('thread-1','repo-1','user-1','Plan',1,1,1,'feature/x','{}');",
            repository.display(),
            worktree.display(),
        ))
        .unwrap();
    store
}

fn key(store: &Store) -> String {
    allocate_goal_key(&store.lock_connection().unwrap(), "repo-1")
        .unwrap()
        .into_inner()
}

#[test]
fn without_plan_folders_the_database_sequence_is_used() {
    let (repository, worktree) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let store = store_with(repository.path(), worktree.path());

    assert_eq!(key(&store), "EXE-1");
}

#[test]
fn plan_folders_never_raise_a_goal_key() {
    let (repository, worktree) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let store = store_with(repository.path(), worktree.path());
    fs::create_dir_all(repository.path().join(".exec/plans/EXE-2-old")).unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO goals(id,user_id,repository_id,slug,key,title,origin,created_at_ms,updated_at_ms)
             VALUES('goal-1','user-1','repo-1','g','EXE-7','Goal','chat',1,1)",
            [],
        )
        .unwrap();

    assert_eq!(key(&store), "EXE-8");
    fs::create_dir_all(repository.path().join(".exec/plans/EXE-50-ignored")).unwrap();
    assert_eq!(key(&store), "EXE-8");
}
