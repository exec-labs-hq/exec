use crate::store::{test_support::store_with_conversation, Store};

fn fixture() -> Store {
    let store = store_with_conversation();
    store.lock_connection().unwrap().execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-2','two@example.test',1,1);
         INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at)
          VALUES('repository-2','user-1','Second','local','/tmp/second','main',1,1),
                ('foreign-repository','user-2','Foreign','local','/tmp/foreign','main',1,1);
         INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path)
          VALUES('thread-2','repository-1','user-1','Background',99,1,1,'b','/tmp/b'),
                ('other-project','repository-2','user-1','Second',1,1,1,'c','/tmp/c'),
                ('foreign-thread','foreign-repository','user-2','Foreign',1,1,1,'f','/tmp/f');"
    ).unwrap();
    store
}

fn resolve(store: &Store, user: &str, repository: &str) -> Option<String> {
    store
        .resolve_repository_user_navigation(user, repository)
        .unwrap()
        .map(|thread| thread.id)
}

fn select(store: &Store, thread: &str, now: i64) -> i64 {
    store
        .record_repository_user_navigation("user-1", "repository-1", thread, now)
        .unwrap()
        .revision
}

#[test]
fn unset_navigation_never_chooses_the_newest_active_worktree() {
    let store = fixture();
    assert_eq!(resolve(&store, "user-1", "repository-1"), None);
    assert_eq!(resolve(&store, "user-1", "missing"), None);
}

#[test]
fn explicit_selection_advances_workspace_activity_without_reordering_chats() {
    let store = fixture();
    let before = store.thread("user-1", "thread-1").unwrap().unwrap();
    let recorded = store
        .record_repository_user_navigation("user-1", "repository-1", "thread-1", 5_000)
        .unwrap();
    assert_eq!(recorded.user_id, "user-1");
    assert_eq!(recorded.repository_id, "repository-1");
    assert_eq!(recorded.last_user_thread_id, "thread-1");
    assert_eq!((recorded.selected_at_ms, recorded.revision), (5_000, 1));
    assert_eq!(
        resolve(&store, "user-1", "repository-1"),
        Some("thread-1".into())
    );
    let mut expected = before;
    expected.updated_at = 5;
    assert_eq!(
        store.thread("user-1", "thread-1").unwrap().unwrap(),
        expected
    );
    assert_eq!(select(&store, "thread-2", 1001), 2);
    assert_eq!(select(&store, "thread-2", 1002), 3);
    assert_eq!(
        resolve(&store, "user-1", "repository-1"),
        Some("thread-2".into())
    );
    let count: i64 = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM repository_user_navigation",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 1, "one pointer per account and project");
}

#[test]
fn background_activity_and_workspace_reads_never_change_selection() {
    let store = fixture();
    select(&store, "thread-1", 1000);
    store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "UPDATE threads SET last_active=9999,updated_at=9999 WHERE id='thread-2';
         UPDATE conversations SET updated_at=9999 WHERE id='conversation-1';",
        )
        .unwrap();
    store.load_workspace("user-1").unwrap();
    store.thread("user-1", "thread-2").unwrap();
    assert_eq!(
        resolve(&store, "user-1", "repository-1"),
        Some("thread-1".into())
    );
    let revision: i64 = store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT revision FROM repository_user_navigation",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(revision, 1);
}

#[test]
fn account_and_project_pointers_are_independent() {
    let store = fixture();
    select(&store, "thread-1", 1000);
    for (user, repository, thread) in [
        ("user-1", "repository-2", "other-project"),
        ("user-2", "foreign-repository", "foreign-thread"),
    ] {
        let recorded = store
            .record_repository_user_navigation(user, repository, thread, 1000)
            .unwrap();
        assert_eq!(recorded.revision, 1);
        assert_eq!(resolve(&store, user, repository), Some(thread.into()));
    }
    assert_eq!(resolve(&store, "user-2", "repository-1"), None);
    assert_eq!(resolve(&store, "user-1", "foreign-repository"), None);
    assert_eq!(
        resolve(&store, "user-1", "repository-1"),
        Some("thread-1".into())
    );
}

#[test]
fn invalid_explicit_targets_cannot_replace_a_valid_selection() {
    let store = fixture();
    select(&store, "thread-1", 1000);
    for (user, repository, thread) in [
        ("user-2", "repository-1", "thread-2"),
        ("user-1", "repository-1", "foreign-thread"),
        ("user-1", "repository-1", "other-project"),
        ("user-1", "foreign-repository", "foreign-thread"),
        ("user-1", "repository-1", "missing"),
        ("user-1", "missing", "thread-1"),
    ] {
        assert!(store
            .record_repository_user_navigation(user, repository, thread, 2000)
            .is_err());
    }
    assert!(store
        .record_repository_user_navigation("user-1", "repository-1", "thread-2", -1)
        .is_err());
    assert_eq!(
        resolve(&store, "user-1", "repository-1"),
        Some("thread-1".into())
    );
    assert_eq!(
        select(&store, "thread-2", 2001),
        2,
        "failed writes never advance revision"
    );
}

#[test]
fn ineligible_targets_are_refused_and_old_pointers_never_fall_back() {
    for mutation in [
        "UPDATE threads SET state='archived' WHERE id='thread-1'",
        "UPDATE threads SET state='archiving' WHERE id='thread-1'",
        "UPDATE threads SET deleted_at=1 WHERE id='thread-1'",
        "UPDATE threads SET user_id='user-2' WHERE id='thread-1'",
        "UPDATE threads SET repository_id='repository-2' WHERE id='thread-1'",
        "UPDATE repositories SET deleted_at=1 WHERE id='repository-1'",
        "UPDATE repositories SET user_id='user-2' WHERE id='repository-1'",
    ] {
        let store = fixture();
        select(&store, "thread-1", 1000);
        store
            .lock_connection()
            .unwrap()
            .execute(mutation, [])
            .unwrap();
        assert_eq!(
            resolve(&store, "user-1", "repository-1"),
            None,
            "{mutation}"
        );
        assert!(
            store
                .record_repository_user_navigation("user-1", "repository-1", "thread-1", 2000,)
                .is_err(),
            "{mutation}"
        );
    }
}

#[test]
fn task_threads_are_never_project_navigation_targets() {
    let store = fixture();
    store.lock_connection().unwrap().execute_batch(
        "INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,kind)
          VALUES('personal',NULL,'user-1','Personal',999,1,1,'','/tmp/personal','task');"
    ).unwrap();
    assert!(store
        .record_repository_user_navigation("user-1", "repository-1", "personal", 1000)
        .is_err());
    assert_eq!(resolve(&store, "user-1", "repository-1"), None);
}

#[test]
fn deleting_a_target_clears_its_pointer_without_choosing_another_worktree() {
    let store = fixture();
    select(&store, "thread-2", 1000);
    store
        .lock_connection()
        .unwrap()
        .execute("DELETE FROM threads WHERE id='thread-2'", [])
        .unwrap();
    assert_eq!(resolve(&store, "user-1", "repository-1"), None);
    assert!(store.thread("user-1", "thread-1").unwrap().is_some());
}
