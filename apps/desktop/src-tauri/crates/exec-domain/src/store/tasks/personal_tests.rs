use super::super::ledger::NewConversationBinding;
use super::super::{Store, Thread, ThreadKind};
use rusqlite::params;
use uuid::Uuid;

fn store() -> Store {
    let store = Store::open_in_memory().unwrap();
    let db = store.connection.lock().unwrap();
    for (id, email) in [("user-1", "a@example.com"), ("user-2", "b@example.com")] {
        db.execute(
            "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES(?1,?2,1,1)",
            params![id, email],
        )
        .unwrap();
    }
    drop(db);
    store
}

fn thread(title: &str, at: i64) -> Thread {
    let id = Uuid::new_v4().to_string();
    Thread {
        loop_info: None,
        worktree_path: format!("/managed/work/{id}"),
        id,
        repository_id: None,
        kind: ThreadKind::Task,
        title: title.into(),
        branch: String::new(),
        last_active: at,
        pinned: false,
        created_at: at,
        updated_at: at,
        state: "active".into(),
        archive_commit: None,
        archived_at: None,
    }
}

fn conversation(store: &Store, thread: &str, id: &str, purpose: Option<&str>, at: i64) {
    store
        .connection
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source, \
               state,created_at,updated_at,purpose) \
             VALUES(?1,?2,'user-1',?1,'codex','generated','idle',?3,?3,?4)",
            params![id, thread, at, purpose],
        )
        .unwrap();
}

fn binding<'a>(id: &'a str, thread: &'a str, user: &'a str) -> NewConversationBinding<'a> {
    NewConversationBinding {
        id,
        thread_id: thread,
        user_id: user,
        title: id,
        title_source: "user",
        harness_id: "codex",
        selected_model_id: None,
        adapter_version: None,
        transcript_protocol: "v1",
        now: 1,
    }
}

/// Creates a personal chat atomically and returns its thread.
fn personal(store: &Store, chat: &str, at: i64) -> Thread {
    let candidate = thread("Chat", at);
    let (created, new) = store
        .create_personal_task_conversation(binding(chat, &candidate.id, "user-1"), &candidate)
        .unwrap();
    assert!(new);
    created
}

fn titles(page: &super::TaskPage) -> Vec<&str> {
    page.tasks.iter().map(|task| task.title.as_str()).collect()
}

#[test]
fn legacy_scope_never_selects_personal_chat_threads() {
    let store = store();
    // The personal thread exists first and is older than the legacy scope.
    personal(&store, "first", 1);
    assert!(store.task_scope("user-1").unwrap().is_none());

    let legacy = thread("Tasks", 5);
    let (scope, inserted) = store.ensure_task_scope("user-1", &legacy).unwrap();
    assert!(inserted);
    assert_eq!(scope.id, legacy.id);

    personal(&store, "second", 9);
    assert_eq!(store.task_scope("user-1").unwrap().unwrap().id, legacy.id);
    let (again, inserted) = store
        .ensure_task_scope("user-1", &thread("Tasks", 10))
        .unwrap();
    assert!(!inserted);
    assert_eq!(again.id, legacy.id);
    assert_eq!(store.live_task_scope_paths().unwrap().len(), 3);
}

#[test]
fn personal_creation_is_atomic_idempotent_and_owner_scoped() {
    let store = store();
    let candidate = thread("Chat", 1);
    let (created, new) = store
        .create_personal_task_conversation(binding("c1", &candidate.id, "user-1"), &candidate)
        .unwrap();
    assert!(new);
    assert_eq!(created.id, candidate.id);
    let (_, new) = store
        .create_personal_task_conversation(binding("c1", &candidate.id, "user-1"), &candidate)
        .unwrap();
    assert!(!new);
    assert!(store
        .personal_task_thread("user-2", &candidate.id)
        .unwrap()
        .is_none());
    // Other account, other conversation on the same thread, mismatched candidate.
    assert!(store
        .create_personal_task_conversation(binding("c1", &candidate.id, "user-2"), &candidate)
        .is_err());
    assert!(store
        .create_personal_task_conversation(binding("c2", &candidate.id, "user-1"), &candidate)
        .is_err());
    assert!(store
        .create_personal_task_conversation(binding("c3", "other", "user-1"), &candidate)
        .is_err());

    // A failing conversation insert rolls the new thread back too.
    let doomed = thread("Chat", 2);
    assert!(store
        .create_personal_task_conversation(binding("c1", &doomed.id, "user-1"), &doomed)
        .is_err());
    assert!(
        store
            .lock_connection()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM threads WHERE id=?1",
                [&doomed.id],
                |r| r.get::<_, i64>(0)
            )
            .unwrap()
            == 0
    );
}

#[test]
fn listing_spans_all_owned_task_threads_and_hides_worker_conversations() {
    let store = store();
    let legacy = thread("Tasks", 1);
    store.ensure_task_scope("user-1", &legacy).unwrap();
    let personal_thread = personal(&store, "personal-chat", 2);
    let personal = personal_thread;
    conversation(&store, &legacy.id, "legacy-chat", None, 10);
    conversation(&store, &personal.id, "worker-chat", None, 30);
    conversation(&store, &personal.id, "archived-worker", None, 40);
    {
        let db = store.connection.lock().unwrap();
        db.execute_batch("PRAGMA foreign_keys=OFF").unwrap();
        for child in ["worker-chat", "archived-worker"] {
            db.execute(
                "INSERT INTO orchestration_worker_attempts(worker_id,generation, \
                   candidate_position,interface_mode,harness_id,child_conversation_id,state, \
                   may_have_mutated) VALUES(?1,1,0,'managed','codex',?1,'running',0)",
                params![child],
            )
            .unwrap();
        }
        db.execute(
            "UPDATE conversations SET archived_at=41 WHERE id='archived-worker'",
            [],
        )
        .unwrap();
        db.execute(
            "UPDATE conversations SET archived_at=42 WHERE id='legacy-chat'",
            [],
        )
        .unwrap();
        db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
    }
    conversation(&store, &personal.id, "other-open", Some("personal"), 50);

    let open = store.tasks_page_all("user-1", None, 10).unwrap();
    assert_eq!(titles(&open), vec!["other-open", "personal-chat"]);
    let archived = store.archived_tasks_page_all("user-1", None, 10).unwrap();
    assert_eq!(titles(&archived), vec!["legacy-chat"]);
    assert!(store
        .tasks_page_all("user-2", None, 10)
        .unwrap()
        .tasks
        .is_empty());
    let scoped = store.tasks_page("user-1", &personal.id, None, 10).unwrap();
    assert_eq!(titles(&scoped), vec!["other-open", "personal-chat"]);
    assert!(store
        .task_archive_candidate("user-1", "personal-chat")
        .is_ok());
}

#[path = "navigation_visibility_tests.rs"]
mod navigation_visibility;
