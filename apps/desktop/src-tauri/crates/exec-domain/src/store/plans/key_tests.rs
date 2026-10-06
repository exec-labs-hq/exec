//! New plan numbers start above every plan folder already in a checkout.

use std::fs;

use super::key::next_plan_number;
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

fn next(store: &Store) -> u64 {
    next_plan_number(&store.lock_connection().unwrap(), "repo-1").unwrap()
}

#[test]
fn without_plan_folders_the_first_number_is_one() {
    let (repository, worktree) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    assert_eq!(next(&store_with(repository.path(), worktree.path())), 1);
}

#[test]
fn a_pulled_or_worktree_plan_folder_raises_the_next_number() {
    let (repository, worktree) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let store = store_with(repository.path(), worktree.path());
    fs::create_dir_all(repository.path().join(".exec/plans/EXE-9-from-a-teammate")).unwrap();
    fs::create_dir_all(worktree.path().join(".exec/plans/EXE-41-in-a-worktree")).unwrap();
    // Not plan folders: wrong prefix, bad name, and a file.
    fs::create_dir_all(repository.path().join(".exec/plans/ABC-900-x")).unwrap();
    fs::create_dir_all(repository.path().join(".exec/plans/EXE-800")).unwrap();
    fs::write(repository.path().join(".exec/plans/notes.md"), "x").unwrap();

    assert_eq!(next(&store), 42);
}

#[test]
fn a_recorded_session_keeps_its_number_reserved_after_its_folder_is_gone() {
    let (repository, worktree) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let store = store_with(repository.path(), worktree.path());
    fs::create_dir_all(repository.path().join(".exec/plans/EXE-2-old")).unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO plan_sessions(conversation_id,user_id,repository_id,plan_folder,thread_id,created_at_ms)
             VALUES('conversation-1','user-1','repo-1','EXE-7-deleted-later','thread-1',1)",
            [],
        )
        .unwrap();

    assert_eq!(next(&store), 8);
}
