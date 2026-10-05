use super::*;

#[tokio::test]
async fn archive_receipt_recovers_the_path_cleared_by_old_startup_cleanup() {
    let f = Fixture::new(true);
    f.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE threads SET worktree_path='' WHERE id='thread-1'",
            [],
        )
        .unwrap();
    assert_eq!(restore(&f).await.state, OperationState::Succeeded);
    assert_eq!(
        f.store
            .thread("user-1", "thread-1")
            .unwrap()
            .unwrap()
            .worktree_path,
        f.folder.to_string_lossy()
    );
    assert_eq!(git(&f.folder, &["branch", "--show-current"]), "thread-1");
}

#[tokio::test]
async fn runtime_only_leftovers_are_preserved_before_restore() {
    let f = Fixture::new(true);
    let worker = f.folder.join(".exec/runs/run_1/workers/control_1");
    for name in ["inbox", "outbox", "events"] {
        std::fs::create_dir_all(worker.join(name)).unwrap();
    }
    std::fs::write(f.folder.join(".exec/.gitignore"), "runs/\n").unwrap();
    assert_eq!(restore(&f).await.state, OperationState::Succeeded);
    assert_eq!(
        std::fs::read_to_string(f.folder.join("keep.txt")).unwrap(),
        "project data"
    );
    let backups = f.private.work_scopes.join("thread-1/archive-leftovers");
    let backup = std::fs::read_dir(backups)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    assert_eq!(
        std::fs::read_to_string(backup.join("worktree/.exec/.gitignore")).unwrap(),
        "runs/\n"
    );
    assert!(backup
        .join("worktree/.exec/runs/run_1/workers/control_1/events")
        .is_dir());
}

#[tokio::test]
async fn leftover_user_files_and_changed_receipts_remain_untouched() {
    let f = Fixture::new(true);
    std::fs::create_dir_all(f.folder.join(".exec")).unwrap();
    std::fs::write(f.folder.join(".exec/user-notes.md"), "keep me").unwrap();
    assert_eq!(restore(&f).await.state, OperationState::Failed);
    assert_eq!(
        std::fs::read_to_string(f.folder.join(".exec/user-notes.md")).unwrap(),
        "keep me"
    );
    std::fs::remove_dir_all(&f.folder).unwrap();
    f.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE threads SET worktree_path='' WHERE id='thread-1'",
            [],
        )
        .unwrap();
    let mut receipt: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&f.receipt).unwrap()).unwrap();
    receipt["repositoryId"] = serde_json::json!("other-repository");
    std::fs::write(&f.receipt, serde_json::to_vec(&receipt).unwrap()).unwrap();
    assert_eq!(restore(&f).await.state, OperationState::Failed);
    assert!(!f.folder.exists());
    assert!(f
        .store
        .archived_thread("user-1", "thread-1")
        .unwrap()
        .is_some());
}

#[tokio::test]
async fn older_receipts_after_project_rename_do_not_block_current_archive() {
    let f = Fixture::new(true);
    f.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE threads SET worktree_path='' WHERE id='thread-1'",
            [],
        )
        .unwrap();
    let mut receipt: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&f.receipt).unwrap()).unwrap();
    receipt["archivedAt"] = serde_json::json!(0);
    receipt["archiveCommit"] = serde_json::json!("older-snapshot");
    receipt["worktreePath"] = serde_json::json!("/old/location");
    let old_family = f.private.archived.join("previous-project-name");
    std::fs::create_dir(&old_family).unwrap();
    std::fs::write(
        old_family.join("thread-1.json"),
        serde_json::to_vec(&receipt).unwrap(),
    )
    .unwrap();
    assert_eq!(restore(&f).await.state, OperationState::Succeeded);
    assert_eq!(
        f.store
            .thread("user-1", "thread-1")
            .unwrap()
            .unwrap()
            .worktree_path,
        f.folder.to_string_lossy()
    );
}
