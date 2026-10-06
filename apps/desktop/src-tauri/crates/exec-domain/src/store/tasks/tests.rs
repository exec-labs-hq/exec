use super::super::{Store, Thread, ThreadKind};
use rusqlite::params;
use uuid::Uuid;

fn store_with_user() -> Store {
    let store = Store::open_in_memory().unwrap();
    store
        .connection
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO users(id,email,updated_at,last_seen_at) \
             VALUES('user-1','person@example.com',1,1)",
            [],
        )
        .unwrap();
    store
}

fn task_thread(updated_at: i64) -> Thread {
    Thread {
        loop_info: None,
        id: Uuid::new_v4().to_string(),
        repository_id: None,
        kind: ThreadKind::Task,
        title: "Tasks".into(),
        branch: String::new(),
        worktree_path: format!("/managed/work/{}", Uuid::new_v4()),
        last_active: updated_at,
        pinned: false,
        created_at: updated_at,
        updated_at,
        state: "active".into(),
        archive_commit: None,
        archived_at: None,
    }
}

fn insert_conversation(store: &Store, scope_id: &str, id: &str, title: &str, updated_at: i64) {
    store
        .connection
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO conversations( \
               id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at \
             ) VALUES(?1,?2,'user-1',?3,'codex','generated','idle',?4,?4)",
            params![id, scope_id, title, updated_at],
        )
        .unwrap();
}

#[test]
fn task_scope_creation_keeps_the_first_candidate_and_is_user_scoped() {
    let store = store_with_user();
    store
        .connection
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO users(id,email,updated_at,last_seen_at) \
             VALUES('user-2','other@example.com',1,1)",
            [],
        )
        .unwrap();

    let first = task_thread(1);
    let second = task_thread(2);
    let other = task_thread(3);

    let (winner, inserted) = store.ensure_task_scope("user-1", &first).unwrap();
    assert!(inserted);
    assert_eq!(winner.id, first.id);
    let (winner, inserted) = store.ensure_task_scope("user-1", &second).unwrap();
    assert!(!inserted);
    assert_eq!(winner.id, first.id);
    let (other_winner, inserted) = store.ensure_task_scope("user-2", &other).unwrap();
    assert!(inserted);
    assert_eq!(other_winner.id, other.id);
    assert_eq!(store.task_scope("user-1").unwrap().unwrap().id, first.id);
    assert_eq!(store.live_task_scope_paths().unwrap().len(), 2);
}

#[test]
fn task_page_is_bounded_ordered_and_cursor_paged() {
    let store = store_with_user();
    let scope = task_thread(1);
    store.ensure_task_scope("user-1", &scope).unwrap();
    insert_conversation(&store, &scope.id, "task-newest", "Newest", 30);
    insert_conversation(&store, &scope.id, "task-middle", "Middle", 20);
    insert_conversation(&store, &scope.id, "task-oldest", "Oldest", 10);

    let first = store.tasks_page("user-1", &scope.id, None, 2).unwrap();
    assert_eq!(
        first
            .tasks
            .iter()
            .map(|task| task.title.as_str())
            .collect::<Vec<_>>(),
        vec!["Newest", "Middle"]
    );
    assert!(first.next_cursor.is_some());

    let second = store
        .tasks_page("user-1", &scope.id, first.next_cursor.as_deref(), 2)
        .unwrap();
    assert_eq!(second.tasks.len(), 1);
    assert_eq!(second.tasks[0].title, "Oldest");
    assert!(second.next_cursor.is_none());
    assert!(store
        .tasks_page("user-1", &scope.id, Some("bad"), 2)
        .is_err());
}
