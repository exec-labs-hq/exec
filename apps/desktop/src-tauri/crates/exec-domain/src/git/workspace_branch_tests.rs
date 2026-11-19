use super::workspace_tests::Repository;
use super::*;

#[tokio::test]
async fn workspace_remote_tracking_checkout_and_current_branch_rename() {
    let repository = Repository::new().await;
    repository.write("file.txt", "base\n");
    repository.commit().await;
    let head = current_head(repository.root()).await.unwrap();
    repository
        .git(&[
            "remote",
            "add",
            "origin",
            repository.root().to_str().unwrap(),
        ])
        .await;
    repository
        .git(&["update-ref", "refs/remotes/origin/feature", &head])
        .await;
    repository
        .action(WorkspaceOperation::SwitchBranch {
            branch: "origin/feature".into(),
        })
        .await
        .unwrap();
    let snapshot = workspace_snapshot(repository.root()).await.unwrap();
    assert_eq!(snapshot.branch.as_deref(), Some("feature"));
    assert_eq!(snapshot.upstream.as_deref(), Some("origin/feature"));
    repository
        .action(WorkspaceOperation::RenameBranch {
            branch: "renamed-feature".into(),
        })
        .await
        .unwrap();
    assert_eq!(
        workspace_snapshot(repository.root())
            .await
            .unwrap()
            .branch
            .as_deref(),
        Some("renamed-feature")
    );
    let error = repository
        .action(WorkspaceOperation::SwitchBranch {
            branch: "@{-1}".into(),
        })
        .await
        .unwrap_err();
    assert_eq!(error.code, "invalid_input");
    assert_eq!(
        workspace_snapshot(repository.root())
            .await
            .unwrap()
            .branch
            .as_deref(),
        Some("renamed-feature")
    );
}

#[tokio::test]
async fn workspace_rebase_pins_base_and_refuses_dirty_worktree() {
    let repository = Repository::new().await;
    repository.write("file.txt", "base\n");
    repository.commit().await;
    repository.git(&["checkout", "-qb", "upstream"]).await;
    repository.write("upstream.txt", "upstream commit\n");
    repository.commit().await;
    let upstream = current_head(repository.root()).await.unwrap();
    repository.git(&["checkout", "-q", "main"]).await;
    repository.write("file.txt", "my draft\n");
    let error = repository
        .action(WorkspaceOperation::Rebase {
            base: "upstream".into(),
        })
        .await
        .unwrap_err();
    assert_eq!(error.code, "invalid_input");
    assert_eq!(
        std::fs::read_to_string(repository.root().join("file.txt")).unwrap(),
        "my draft\n"
    );
    repository
        .action(WorkspaceOperation::Discard {
            paths: vec!["file.txt".into()],
        })
        .await
        .unwrap();
    repository
        .action(WorkspaceOperation::Rebase {
            base: "upstream".into(),
        })
        .await
        .unwrap();
    assert_eq!(current_head(repository.root()).await.unwrap(), upstream);
    assert_eq!(
        workspace_snapshot(repository.root())
            .await
            .unwrap()
            .branch
            .as_deref(),
        Some("main")
    );
}

#[tokio::test]
async fn workspace_patch_ignores_custom_colors_prefixes_and_external_diff() {
    let repository = Repository::new().await;
    repository.write("file.txt", "before\n");
    repository.commit().await;
    repository.git(&["config", "color.ui", "always"]).await;
    repository.git(&["config", "diff.noprefix", "true"]).await;
    repository
        .git(&["config", "diff.mnemonicPrefix", "true"])
        .await;
    repository.git(&["config", "diff.external", "false"]).await;
    repository.write("file.txt", "after\n");
    let patch = workspace_diff(repository.root(), "file.txt", false)
        .await
        .unwrap();
    assert!(patch.contains("--- a/file.txt\n"));
    assert!(patch.contains("+++ b/file.txt\n"));
    assert!(!patch.contains('\u{1b}'));
    let oid = current_head(repository.root()).await.unwrap();
    let patch = workspace_commit_diff(
        repository.root(),
        &WorkspaceCommitDiffRequest {
            oid,
            path: None,
            base_oid: None,
        },
    )
    .await
    .unwrap();
    assert!(patch.contains("+++ b/file.txt\n"));
    assert!(!patch.contains('\u{1b}'));
}

#[tokio::test]
async fn workspace_snapshot_does_not_refresh_index_on_read() {
    let repository = Repository::new().await;
    repository.write("file.txt", "unchanged\n");
    repository.commit().await;
    let index = repository.root().join(".git/index");
    let before = std::fs::read(&index).unwrap();
    repository.write("file.txt", "unchanged\n");
    std::fs::OpenOptions::new()
        .write(true)
        .open(repository.root().join("file.txt"))
        .unwrap()
        .set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(2))
        .unwrap();
    let snapshot = workspace_snapshot(repository.root()).await.unwrap();
    assert!(snapshot.files.is_empty());
    assert_eq!(std::fs::read(&index).unwrap(), before);
    let _ = workspace_diff(repository.root(), "file.txt", false)
        .await
        .unwrap();
    assert_eq!(std::fs::read(index).unwrap(), before);
}

#[tokio::test]
async fn workspace_publish_uses_single_non_origin_remote_and_refuses_ambiguous_remotes() {
    let repository = Repository::new().await;
    repository.write("file.txt", "publish me\n");
    repository.commit().await;

    let upstream_dir = tempfile::tempdir().unwrap();
    git(upstream_dir.path(), &["init", "--bare", "-q"])
        .await
        .unwrap();
    repository
        .git(&[
            "remote",
            "add",
            "upstream",
            upstream_dir.path().to_str().unwrap(),
        ])
        .await;

    repository.action(WorkspaceOperation::Push).await.unwrap();
    let snapshot = workspace_snapshot(repository.root()).await.unwrap();
    assert_eq!(snapshot.upstream.as_deref(), Some("upstream/main"));

    let backup_dir = tempfile::tempdir().unwrap();
    git(backup_dir.path(), &["init", "--bare", "-q"])
        .await
        .unwrap();
    repository
        .git(&[
            "remote",
            "add",
            "backup",
            backup_dir.path().to_str().unwrap(),
        ])
        .await;
    repository
        .action(WorkspaceOperation::CreateBranch {
            branch: "ambiguous-publish".into(),
        })
        .await
        .unwrap();
    let ambiguous = repository
        .action(WorkspaceOperation::Push)
        .await
        .unwrap_err();
    assert_eq!(ambiguous.code, "invalid_input");

    repository
        .git(&["config", "remote.pushDefault", "backup"])
        .await;
    repository.action(WorkspaceOperation::Push).await.unwrap();
    let snapshot = workspace_snapshot(repository.root()).await.unwrap();
    assert_eq!(
        snapshot.upstream.as_deref(),
        Some("backup/ambiguous-publish")
    );
}
