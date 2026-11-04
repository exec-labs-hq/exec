use super::*;
use crate::operation::OperationManager;
use crate::repository_operations::archive_test_support::Supervisor;

pub(super) fn fixture() -> Fixture {
    let f = Fixture::new(false);
    let scope = f.private.work_scopes.join("thread-1");
    std::fs::create_dir_all(&scope).unwrap();
    std::fs::write(scope.join("keep.txt"), "shared task scope").unwrap();
    f.store.lock_connection().unwrap().execute("UPDATE threads SET kind='task',repository_id=NULL,branch='',state='active',worktree_path=?1 WHERE id='thread-1'", [scope.to_string_lossy()]).unwrap();
    f.store.lock_connection().unwrap().execute_batch("INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at) VALUES('other-task','thread-1','user-1','Keep task','codex','generated','ready',1,1);").unwrap();
    let keep = f.private.conversations.join("other-task");
    std::fs::create_dir_all(&keep).unwrap();
    std::fs::write(keep.join("keep.txt"), "other task history").unwrap();
    f.store
        .archive_task_conversation("user-1", "conversation-1", 2)
        .unwrap();
    f
}

#[tokio::test]
async fn task_archive_deletion_removes_one_chat_and_preserves_shared_scope_and_other_tasks() {
    let f = fixture();
    assert_eq!(
        f.store
            .tasks_page("user-1", "thread-1", None, 10)
            .unwrap()
            .tasks[0]
            .conversation_id,
        "other-task"
    );
    let archived = f
        .store
        .archived_tasks_page("user-1", "thread-1", None, 10)
        .unwrap();
    assert_eq!(archived.tasks[0].conversation_id, "conversation-1");
    assert_eq!(archived.tasks[0].archived_at, Some(2));
    assert!(f
        .store
        .archived_tasks_page("other-user", "thread-1", None, 10)
        .unwrap()
        .tasks
        .is_empty());
    let operations = Arc::new(OperationManager::default());
    let accepted = super::super::delete_task_archive::start_delete_archived_task(
        operations.clone(),
        Arc::new(Supervisor),
        f.private.clone(),
        f.store.clone(),
        "user-1".into(),
        "conversation-1".into(),
    )
    .await
    .unwrap();
    let result = tokio::time::timeout(std::time::Duration::from_secs(10), async {
        loop {
            let s = operations.get(&accepted.id).unwrap().unwrap();
            if s.state.is_terminal() {
                return s;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(
        result.state,
        OperationState::Succeeded,
        "{:?}",
        result.terminal_error
    );
    assert!(!f.private.conversations.join("conversation-1").exists());
    assert!(f.private.conversations.join("other-task/keep.txt").exists());
    assert!(f.private.work_scopes.join("thread-1/keep.txt").exists());
    assert!(f.store.thread("user-1", "thread-1").unwrap().is_some());
    assert!(f
        .store
        .archived_tasks_page("user-1", "thread-1", None, 10)
        .unwrap()
        .tasks
        .is_empty());
    assert_eq!(
        f.store
            .tasks_page("user-1", "thread-1", None, 10)
            .unwrap()
            .tasks
            .len(),
        1
    );
}

#[tokio::test]
async fn task_archive_deletion_denies_other_owners_and_live_tasks() {
    let f = fixture();
    let operations = Arc::new(OperationManager::default());
    for (user, chat) in [("other-user", "conversation-1"), ("user-1", "other-task")] {
        assert!(
            super::super::delete_task_archive::start_delete_archived_task(
                operations.clone(),
                Arc::new(Supervisor),
                f.private.clone(),
                f.store.clone(),
                user.into(),
                chat.into()
            )
            .await
            .is_err()
        );
    }
    assert!(f.private.conversations.join("conversation-1").exists());
}

#[test]
fn archived_task_paging_is_bounded_and_excludes_active_tasks() {
    let f = fixture();
    f.store
        .archive_task_conversation("user-1", "other-task", 20)
        .unwrap();
    let first = f
        .store
        .archived_tasks_page("user-1", "thread-1", None, 1)
        .unwrap();
    assert_eq!(first.tasks.len(), 1);
    assert_eq!(first.tasks[0].conversation_id, "other-task");
    let second = f
        .store
        .archived_tasks_page("user-1", "thread-1", first.next_cursor.as_deref(), 1)
        .unwrap();
    assert_eq!(second.tasks[0].conversation_id, "conversation-1");
    assert!(second.next_cursor.is_none());
    assert!(f
        .store
        .tasks_page("user-1", "thread-1", None, 1)
        .unwrap()
        .tasks
        .is_empty());
}
