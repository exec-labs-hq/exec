use super::*;
use crate::store::ledger::NewConversationBinding;
use crate::store::PublicUser;
use crate::store::{Store, ThreadKind};
use std::path::PathBuf;
use uuid::Uuid;

#[path = "personal_visibility_tests.rs"]
mod visibility;

struct Temp(PathBuf);

impl Temp {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("exec-personal-task-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn user(id: &str) -> PublicUser {
    PublicUser {
        id: id.into(),
        email: format!("{id}@example.com"),
        email_verified: true,
        display_name: "Person".into(),
        given_name: "Per".into(),
        family_name: "Son".into(),
        avatar_url: String::new(),
    }
}

fn setup() -> (Temp, TaskService, Store) {
    let temp = Temp::new();
    let service = TaskService::new(temp.0.join("work_scopes")).unwrap();
    let store = Store::open_in_memory().unwrap();
    store.upsert_user(&user("user-1")).unwrap();
    store.upsert_user(&user("user-2")).unwrap();
    (temp, service, store)
}

fn binding<'a>(id: &'a str, thread: &'a str, user: &'a str) -> NewConversationBinding<'a> {
    NewConversationBinding {
        id,
        thread_id: thread,
        user_id: user,
        title: "Chat",
        title_source: "user",
        harness_id: "codex",
        selected_model_id: None,
        adapter_version: None,
        transcript_protocol: "v1",
        now: 5,
    }
}

fn purpose(store: &Store, id: &str) -> Option<String> {
    store
        .lock_connection()
        .unwrap()
        .query_row("SELECT purpose FROM conversations WHERE id=?1", [id], |r| {
            r.get(0)
        })
        .unwrap()
}

#[test]
fn personal_chat_gets_own_thread_folder_and_purpose_atomically_and_idempotently() {
    let (_temp, service, store) = setup();
    let legacy = load_tasks_for_user(&service, &store, "user-1", None, 10).unwrap();
    let legacy_dir = service
        .resolve_execution_directory(&store.task_scope("user-1").unwrap().unwrap())
        .unwrap();
    std::fs::write(legacy_dir.join("keep.txt"), "legacy").unwrap();

    let id = Uuid::new_v4().to_string();
    let thread = service
        .create_personal_conversation(&store, binding("chat", &id, "user-1"))
        .unwrap();
    assert_eq!(
        (thread.id.as_str(), thread.kind),
        (id.as_str(), ThreadKind::Task)
    );
    assert_eq!(purpose(&store, "chat").as_deref(), Some("personal"));
    let dir = service.resolve_execution_directory(&thread).unwrap();
    assert_ne!(dir, legacy_dir);
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
    assert_eq!(
        std::fs::read_to_string(legacy_dir.join("keep.txt")).unwrap(),
        "legacy"
    );

    let again = service
        .create_personal_conversation(&store, binding("chat", &id, "user-1"))
        .unwrap();
    assert_eq!(again.id, thread.id);
    assert_eq!(
        store.task_scope("user-1").unwrap().unwrap().id,
        legacy.scope_id
    );
    service.reconcile_orphans(&store).unwrap();
    assert!(dir.is_dir());

    let page = load_tasks_for_user(&service, &store, "user-1", None, 10).unwrap();
    assert_eq!(page.scope_id, legacy.scope_id);
    assert_eq!(page.tasks.len(), 1);
    assert_eq!(page.tasks[0].scope_id, id);
    store
        .archive_task_conversation("user-1", "chat", 9)
        .unwrap();
    assert_eq!(
        load_archived_tasks_for_user(&store, "user-1", None, 10)
            .unwrap()
            .tasks
            .len(),
        1
    );
}

#[test]
fn failed_creation_leaves_no_thread_conversation_or_folder_and_is_account_scoped() {
    let (_temp, service, store) = setup();
    let id = Uuid::new_v4().to_string();
    let owned = service
        .create_personal_conversation(&store, binding("chat", &id, "user-1"))
        .unwrap();
    let dir = service.resolve_execution_directory(&owned).unwrap();

    // Another account naming the same thread, or reusing the conversation id.
    assert!(service
        .create_personal_conversation(&store, binding("chat", &id, "user-2"))
        .is_err());
    assert!(dir.is_dir());

    // Conversation insert fails after the thread insert: all rolled back, folder removed.
    let second = Uuid::new_v4().to_string();
    assert!(service
        .create_personal_conversation(&store, binding("chat", &second, "user-1"))
        .is_err());
    assert!(!service.root.join(&second).exists());
    assert!(store
        .personal_task_thread("user-1", &second)
        .unwrap()
        .is_none());
    let threads: i64 = store
        .lock_connection()
        .unwrap()
        .query_row("SELECT COUNT(*) FROM threads WHERE id=?1", [&second], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(threads, 0);
    assert!(service
        .create_personal_conversation(&store, binding("x", "not-a-uuid", "user-1"))
        .is_err());
}

#[test]
fn retry_compares_the_immutable_request_not_later_bound_state() {
    let (_temp, service, store) = setup();
    let id = Uuid::new_v4().to_string();
    let mut first = binding("chat", &id, "user-1");
    first.selected_model_id = Some("model-a");
    let thread = service
        .create_personal_conversation(&store, first.clone())
        .unwrap();

    // Binding mutates the selected model and title; the same request still matches.
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET selected_model_id='bound', title='Renamed' WHERE id='chat'",
            [],
        )
        .unwrap();
    let mut retry = first.clone();
    retry.now = 99;
    retry.title = "Another title";
    assert_eq!(
        service
            .create_personal_conversation(&store, retry)
            .unwrap()
            .id,
        thread.id
    );

    let mut other_model = first.clone();
    other_model.selected_model_id = Some("model-b");
    let mut no_model = first.clone();
    no_model.selected_model_id = None;
    let mut other_harness = first.clone();
    other_harness.harness_id = "claude_code";
    let mut other_protocol = first;
    other_protocol.transcript_protocol = "v2";
    for changed in [other_model, no_model, other_harness, other_protocol] {
        assert!(service
            .create_personal_conversation(&store, changed)
            .is_err());
    }
}

#[cfg(unix)]
#[test]
fn a_sibling_symlink_never_resolves_to_another_chats_folder() {
    let (_temp, service, store) = setup();
    let (a, b) = (Uuid::new_v4().to_string(), Uuid::new_v4().to_string());
    let thread_a = service
        .create_personal_conversation(&store, binding("chat-a", &a, "user-1"))
        .unwrap();
    let thread_b = service
        .create_personal_conversation(&store, binding("chat-b", &b, "user-1"))
        .unwrap();
    let folder_b = service.resolve_execution_directory(&thread_b).unwrap();

    // tasks/A is replaced by a link to tasks/B, inside the same root.
    let path_a = service.root.join(&a);
    std::fs::remove_dir_all(&path_a).unwrap();
    std::os::unix::fs::symlink(&folder_b, &path_a).unwrap();

    assert!(service.resolve_execution_directory(&thread_a).is_err());
    assert_eq!(
        service.resolve_execution_directory(&thread_b).unwrap(),
        folder_b
    );
}
