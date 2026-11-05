//! Archived Task history is readable by its owner, and only as history.

use super::*;
use crate::store::tests::store_with_conversation;

fn archived_store(kind: &str) -> Store {
    let store = store_with_conversation();
    let task = if kind == "task" {
        "UPDATE threads SET kind='task',repository_id=NULL,branch='' WHERE id='thread-1'; "
    } else {
        ""
    };
    store
        .connection
        .lock()
        .unwrap()
        .execute_batch(&format!(
            "{task}UPDATE threads SET last_active_conversation_id=NULL WHERE id='thread-1'; \
             UPDATE conversations SET archived_at=90,state='closed' WHERE id='conversation-1';"
        ))
        .unwrap();
    store
}

fn pointer(store: &Store) -> Option<String> {
    store
        .connection
        .lock()
        .unwrap()
        .query_row(
            "SELECT last_active_conversation_id FROM threads WHERE id='thread-1'",
            [],
            |row| row.get(0),
        )
        .unwrap()
}

#[test]
fn an_owner_opens_archived_task_history_read_only_without_selecting_it() {
    let store = archived_store("task");
    let opened = store
        .open_conversation("user-1", "conversation-1", 10)
        .unwrap();
    assert_eq!(opened.binding.id, "conversation-1");
    assert!(
        opened.read_only,
        "archived history is marked read-only by native"
    );
    assert_eq!(
        pointer(&store),
        None,
        "reading history never selects an archived chat"
    );
}

#[test]
fn archived_history_is_refused_to_other_accounts_and_never_resumable() {
    let store = archived_store("task");
    assert!(matches!(
        store.open_conversation("user-2", "conversation-1", 10),
        Err(LedgerError::UnknownConversation)
    ));
    assert!(
        store
            .conversation_binding("user-1", "conversation-1")
            .unwrap()
            .is_none(),
        "resume and warm admission keep refusing archived conversations"
    );
}

#[test]
fn archived_project_conversations_stay_refused() {
    let store = archived_store("repository");
    assert!(matches!(
        store.open_conversation("user-1", "conversation-1", 10),
        Err(LedgerError::UnknownConversation)
    ));
}

#[test]
fn an_active_task_opens_writable() {
    let store = archived_store("task");
    store
        .connection
        .lock()
        .unwrap()
        .execute(
            "UPDATE conversations SET archived_at=NULL,state='ready'",
            [],
        )
        .unwrap();
    let opened = store
        .open_conversation("user-1", "conversation-1", 10)
        .unwrap();
    assert!(!opened.read_only);
    assert_eq!(pointer(&store).as_deref(), Some("conversation-1"));
}
