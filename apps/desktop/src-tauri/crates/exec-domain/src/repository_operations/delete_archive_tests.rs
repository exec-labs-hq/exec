use super::archive_test_support::{git, Fixture};
use super::*;

#[tokio::test]
async fn delete_archive_removes_private_history_receipt_refs_and_owned_folder_but_preserves_project_and_shared_handoffs(
) {
    let f = Fixture::new(true);
    std::fs::create_dir_all(&f.folder).unwrap();
    std::fs::write(f.folder.join("leftover.txt"), "leftover").unwrap();
    assert_eq!(
        f.delete("user-1").await.unwrap().state,
        OperationState::Succeeded
    );
    assert!(!f.folder.exists());
    assert!(!f.receipt.exists());
    assert!(!f.private.conversations.join("conversation-1").exists());
    assert!(f.repository.join("keep.txt").exists());
    assert!(f.private.root.join("handoffs/keep.md").exists());
    assert!(f
        .store
        .archived_thread("user-1", "thread-1")
        .unwrap()
        .is_none());
    assert!(git(
        &f.repository,
        &[
            "for-each-ref",
            "refs/exec-archive-heads",
            "refs/heads/thread-1"
        ]
    )
    .is_empty());
}
#[tokio::test]
async fn delete_archive_without_snapshot_or_folder_still_deletes_history() {
    let f = Fixture::new(false);
    assert_eq!(
        f.delete("user-1").await.unwrap().state,
        OperationState::Succeeded
    );
    assert!(!f.private.conversations.join("conversation-1").exists());
}
#[tokio::test]
async fn delete_archive_wrong_owner_and_symlink_leave_data_intact() {
    let f = Fixture::new(true);
    assert!(f.delete("other-user").await.is_err());
    std::fs::create_dir_all(f.folder.parent().unwrap()).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&f.repository, &f.folder).unwrap();
    assert_eq!(
        f.delete("user-1").await.unwrap().state,
        OperationState::Failed
    );
    assert!(f.receipt.exists());
    assert!(f.repository.join("keep.txt").exists());
    assert!(f.private.conversations.join("conversation-1").exists());
}
#[tokio::test]
async fn delete_archive_modified_ref_fails_before_removing_chat_files() {
    let f = Fixture::new(true);
    std::fs::write(f.repository.join("next.txt"), "keep new changes").unwrap();
    git(&f.repository, &["add", "next.txt"]);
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
    assert_eq!(
        f.delete("user-1").await.unwrap().state,
        OperationState::Failed
    );
    assert!(f.receipt.exists());
    assert!(f.private.conversations.join("conversation-1").exists());
}

#[path = "delete_archive_tests/legacy.rs"]
mod legacy;

#[tokio::test]
async fn deletion_still_cleans_exec_history_when_project_folder_is_already_gone() {
    let f = Fixture::new(true);
    std::fs::remove_dir_all(&f.repository).unwrap();
    assert_eq!(
        f.delete("user-1").await.unwrap().state,
        OperationState::Succeeded
    );
    assert!(!f.receipt.exists());
    assert!(!f.private.conversations.join("conversation-1").exists());
}

#[test]
fn reserved_artifact_directories_cannot_be_deleted_as_conversation_ids() {
    let f = Fixture::new(false);
    let repository = f
        .store
        .repository("user-1", "repository-1")
        .unwrap()
        .unwrap();
    let thread = f
        .store
        .archived_thread("user-1", "thread-1")
        .unwrap()
        .unwrap();
    for id in ["objects", "staging", "Objects", "sTaGiNg"] {
        assert!(super::delete_archive_files::owned_paths(
            &f.private,
            &f.visible,
            &repository,
            &thread,
            &[id.into()],
            &[],
        )
        .is_err());
    }
}

#[path = "delete_archive_tests/task.rs"]
mod task;

#[path = "delete_archive_tests/personal_task.rs"]
mod personal_task;
