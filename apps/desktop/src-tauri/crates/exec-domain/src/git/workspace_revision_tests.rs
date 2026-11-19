use super::workspace_tests::Repository;
use super::*;

#[tokio::test]
async fn workspace_stash_revision_detects_older_drop_with_unchanged_top() {
    let repository = Repository::new().await;
    repository.write("file.txt", "base\n");
    repository.commit().await;
    repository.write("file.txt", "older stash\n");
    repository
        .action(WorkspaceOperation::StashSave {
            message: "older".into(),
        })
        .await
        .unwrap();
    repository.write("file.txt", "newer stash\n");
    repository
        .action(WorkspaceOperation::StashSave {
            message: "newer".into(),
        })
        .await
        .unwrap();
    let before = workspace_snapshot(repository.root()).await.unwrap();
    assert_eq!(before.stashes.len(), 2);
    repository.git(&["stash", "drop", "stash@{1}"]).await;
    let after = workspace_snapshot(repository.root()).await.unwrap();
    assert_ne!(before.revision, after.revision);
    let stale = workspace_action(
        repository.root(),
        WorkspaceAction {
            operation: WorkspaceOperation::StashDrop {
                reference: "stash@{0}".into(),
            },
            expected_revision: Some(before.revision),
        },
    )
    .await
    .unwrap_err();
    assert_eq!(stale.code, "repository_changed");
    assert_eq!(
        workspace_snapshot(repository.root())
            .await
            .unwrap()
            .stashes
            .len(),
        1
    );
}

#[cfg(unix)]
#[tokio::test]
async fn workspace_revision_reads_link_identity_without_following_external_contents() {
    let repository = Repository::new().await;
    let outside = tempfile::tempdir().unwrap();
    let target = outside.path().join("secret.txt");
    std::fs::write(&target, "private data\n").unwrap();
    std::os::unix::fs::symlink(&target, repository.root().join("link.txt")).unwrap();
    let first = workspace_snapshot(repository.root()).await.unwrap();
    std::fs::write(&target, "completely different private data\n").unwrap();
    let second = workspace_snapshot(repository.root()).await.unwrap();
    assert_eq!(first.revision, second.revision);
    assert_eq!(second.files[0].path, "link.txt");
}

#[tokio::test]
async fn workspace_snapshot_succeeds_with_large_untracked_file_above_256_mb() {
    let repository = Repository::new().await;
    let large_path = repository.root().join("dataset.bin");
    let file = std::fs::File::create(&large_path).unwrap();
    file.set_len(300 * 1024 * 1024).unwrap();
    drop(file);

    let first = workspace_snapshot(repository.root()).await.unwrap();
    assert_eq!(first.files.len(), 1);
    assert_eq!(first.files[0].path, "dataset.bin");

    let file = std::fs::OpenOptions::new()
        .write(true)
        .open(&large_path)
        .unwrap();
    file.set_len(300 * 1024 * 1024 + 64).unwrap();
    drop(file);

    let second = workspace_snapshot(repository.root()).await.unwrap();
    assert_ne!(first.revision, second.revision);
}
