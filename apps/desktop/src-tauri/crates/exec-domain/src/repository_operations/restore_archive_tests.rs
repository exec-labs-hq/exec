use super::archive_test_support::{git, Fixture, Supervisor};
use super::*;
use crate::event_sink::NullEventSink;
use crate::operation::OperationManager;

async fn restore(f: &Fixture) -> OperationSnapshot {
    let operations = Arc::new(OperationManager::default());
    let accepted = start_restore_archived_worktree(
        operations.clone(),
        Arc::new(Supervisor),
        f.visible.clone(),
        f.private.clone(),
        "thread-1".into(),
        f.store.clone(),
        "user-1".into(),
    )
    .await
    .unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(10), async {
        loop {
            let snapshot = operations.get(&accepted.id).unwrap().unwrap();
            if snapshot.state.is_terminal() {
                return snapshot;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn unarchive_restores_saved_files_branch_identity_and_history() {
    let f = Fixture::new(true);
    let before = f
        .store
        .archived_thread("user-1", "thread-1")
        .unwrap()
        .unwrap();
    assert_eq!(restore(&f).await.state, OperationState::Succeeded);
    let after = f.store.thread("user-1", "thread-1").unwrap().unwrap();
    assert_eq!(after.id, before.id);
    assert_eq!(after.title, before.title);
    assert_eq!(after.branch, before.branch);
    assert_eq!(after.worktree_path, before.worktree_path);
    assert_eq!(after.pinned, before.pinned);
    assert_eq!(after.last_active, before.last_active);
    assert_eq!(after.state, "active");
    assert!(after.archived_at.is_none());
    assert!(after.archive_commit.is_none());
    assert_eq!(
        git(&f.folder, &["rev-parse", "HEAD"]),
        before.archive_commit.unwrap()
    );
    assert_eq!(
        std::fs::read_to_string(f.folder.join("keep.txt")).unwrap(),
        "project data"
    );
    assert!(f
        .store
        .conversation_binding("user-1", "conversation-1")
        .unwrap()
        .is_some());
    assert!(f
        .private
        .conversations
        .join("conversation-1/output.txt")
        .exists());
    assert!(f.private.root.join("handoffs/keep.md").exists());
}

#[tokio::test]
async fn restore_retry_settles_an_exact_checkout_left_before_database_commit() {
    let f = Fixture::new(true);
    std::fs::create_dir_all(f.folder.parent().unwrap()).unwrap();
    git(
        &f.repository,
        &[
            "worktree",
            "add",
            "--",
            f.folder.to_str().unwrap(),
            "thread-1",
        ],
    );
    assert_eq!(restore(&f).await.state, OperationState::Succeeded);
    assert_eq!(git(&f.folder, &["branch", "--show-current"]), "thread-1");
}

#[tokio::test]
async fn missing_branch_is_recreated_only_at_the_saved_commit() {
    let f = Fixture::new(true);
    git(&f.repository, &["branch", "-D", "thread-1"]);
    assert_eq!(restore(&f).await.state, OperationState::Succeeded);
    assert_eq!(git(&f.folder, &["branch", "--show-current"]), "thread-1");
}

#[tokio::test]
async fn restore_preserves_conflicting_folders_and_incomplete_checkouts() {
    let f = Fixture::new(true);
    std::fs::create_dir_all(&f.folder).unwrap();
    std::fs::write(f.folder.join("keep.txt"), "external data").unwrap();
    assert_eq!(restore(&f).await.state, OperationState::Failed);
    assert_eq!(
        std::fs::read_to_string(f.folder.join("keep.txt")).unwrap(),
        "external data"
    );
    std::fs::remove_dir_all(&f.folder).unwrap();
    git(
        &f.repository,
        &[
            "worktree",
            "add",
            "--",
            f.folder.to_str().unwrap(),
            "thread-1",
        ],
    );
    std::fs::remove_file(f.folder.join("keep.txt")).unwrap();
    assert_eq!(restore(&f).await.state, OperationState::Failed);
    assert!(f
        .store
        .archived_thread("user-1", "thread-1")
        .unwrap()
        .is_some());
}

#[tokio::test]
async fn restore_refuses_missing_snapshot_changed_branch_and_wrong_owner() {
    let missing = Fixture::new(false);
    assert_eq!(
        restore(&missing).await.terminal_error.unwrap().code,
        "snapshot_unavailable"
    );
    let f = Fixture::new(true);
    let operation = start_restore_archived_worktree(
        Arc::new(OperationManager::default()),
        Arc::new(Supervisor),
        f.visible.clone(),
        f.private.clone(),
        "thread-1".into(),
        f.store.clone(),
        "other-user".into(),
    )
    .await;
    assert!(operation.is_err());
    std::fs::write(f.repository.join("new.txt"), "new branch content").unwrap();
    git(&f.repository, &["add", "new.txt"]);
    git(
        &f.repository,
        &[
            "-c",
            "user.name=QA",
            "-c",
            "user.email=qa@example.com",
            "commit",
            "-m",
            "new",
        ],
    );
    git(
        &f.repository,
        &["update-ref", "refs/heads/thread-1", "HEAD"],
    );
    assert_eq!(restore(&f).await.state, OperationState::Failed);
    assert!(!f.folder.exists());
    assert!(f
        .store
        .archived_thread("user-1", "thread-1")
        .unwrap()
        .is_some());
}

#[tokio::test]
async fn task_restore_keeps_conversation_id_and_shared_scope_without_touching_peer_tasks() {
    let f = Fixture::new(false);
    f.store.lock_connection().unwrap().execute_batch(
        "UPDATE threads SET kind='task',repository_id=NULL,branch='',state='active',archived_at=NULL WHERE id='thread-1'; \
         UPDATE conversations SET archived_at=1,state='closed' WHERE id='conversation-1'; \
         INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at,archived_at) \
         VALUES('42','thread-1','user-1','Peer task','codex','user','closed',1,1,1);"
    ).unwrap();
    assert!(restore_archived_task(
        Arc::new(Supervisor),
        f.store.clone(),
        "other-user".into(),
        "conversation-1".into()
    )
    .await
    .is_err());
    let result = restore_archived_task(
        Arc::new(Supervisor),
        f.store.clone(),
        "user-1".into(),
        "conversation-1".into(),
    )
    .await
    .unwrap();
    assert_eq!(result["conversationId"], "conversation-1");
    assert!(f
        .store
        .conversation_binding("user-1", "conversation-1")
        .unwrap()
        .is_some());
    assert!(f
        .store
        .archived_task_scope("user-1", "42")
        .unwrap()
        .is_some());
    assert_eq!(
        f.store.thread("user-1", "thread-1").unwrap().unwrap().kind,
        ThreadKind::Task
    );
    assert!(f
        .private
        .conversations
        .join("conversation-1/output.txt")
        .exists());
    assert!(!f.folder.exists());
}

mod race;
mod recovery;

#[path = "inactive_worktree_integration_tests.rs"]
mod inactive_worktree_integration_tests;
