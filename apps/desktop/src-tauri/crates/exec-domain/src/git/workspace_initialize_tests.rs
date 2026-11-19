use std::path::Path;

use super::workspace_tests::Repository;
use super::*;

async fn act(
    root: &Path,
    operation: WorkspaceOperation,
) -> Result<(), crate::reliability::ServiceError> {
    let revision = workspace_snapshot(root).await?.revision;
    workspace_action(
        root,
        WorkspaceAction {
            operation,
            expected_revision: Some(revision),
        },
    )
    .await
}

#[tokio::test]
async fn workspace_plain_folder_initializes_without_remote_or_automatic_commit() {
    let folder = tempfile::tempdir().unwrap();
    std::fs::write(folder.path().join("README.md"), "existing user content\n").unwrap();
    let plain = workspace_snapshot(folder.path()).await.unwrap();
    assert!(!plain.is_repository && !plain.has_remote);
    assert!(plain.branch.is_none() && plain.head.is_none() && plain.upstream.is_none());
    assert!(
        plain.files.is_empty()
            && plain.commits.is_empty()
            && plain.branches.is_empty()
            && plain.stashes.is_empty()
    );
    assert!(!folder.path().join(".git").exists());
    std::fs::write(folder.path().join("notes.md"), "not automatically staged\n").unwrap();
    assert_eq!(
        workspace_snapshot(folder.path()).await.unwrap().revision,
        plain.revision
    );
    workspace_action(
        folder.path(),
        WorkspaceAction {
            operation: WorkspaceOperation::Initialize,
            expected_revision: Some(plain.revision),
        },
    )
    .await
    .unwrap();
    let initialized = workspace_snapshot(folder.path()).await.unwrap();
    assert!(initialized.is_repository && !initialized.has_remote);
    assert_eq!(initialized.branch.as_deref(), Some("main"));
    assert!(initialized.head.is_none() && initialized.upstream.is_none());
    assert_eq!(initialized.files.len(), 2);
    assert!(initialized
        .files
        .iter()
        .all(|file| file.index_status == "?"));
    assert_eq!(
        std::fs::read_to_string(folder.path().join("README.md")).unwrap(),
        "existing user content\n"
    );
    assert!(git(folder.path(), &["remote"]).await.unwrap().is_empty());

    git(folder.path(), &["config", "user.name", "Exec Tests"])
        .await
        .unwrap();
    git(folder.path(), &["config", "user.email", "test@exec.local"])
        .await
        .unwrap();
    act(
        folder.path(),
        WorkspaceOperation::Stage {
            paths: vec!["README.md".into()],
        },
    )
    .await
    .unwrap();
    act(
        folder.path(),
        WorkspaceOperation::Commit {
            message: "First local commit".into(),
        },
    )
    .await
    .unwrap();
    let local = workspace_snapshot(folder.path()).await.unwrap();
    assert!(local.head.is_some() && !local.has_remote);
    assert_eq!(local.files.len(), 1);
    assert_eq!(local.files[0].path, "notes.md");
    let head = local.head;
    for operation in [
        WorkspaceOperation::Fetch,
        WorkspaceOperation::Pull,
        WorkspaceOperation::Push,
    ] {
        assert_eq!(
            act(folder.path(), operation).await.unwrap_err().code,
            "remote_required"
        );
    }
    assert_eq!(workspace_snapshot(folder.path()).await.unwrap().head, head);
    assert!(!std::fs::read_dir(folder.path()).unwrap().any(|entry| entry
        .unwrap()
        .file_name()
        .to_string_lossy()
        .starts_with(".exec-git-init-")));
}

#[tokio::test]
async fn workspace_initialize_never_reinitializes_existing_or_parent_repository() {
    let repository = Repository::new().await;
    repository.write("file.txt", "user work\n");
    repository.commit().await;
    let config = std::fs::read(repository.root().join(".git/config")).unwrap();
    let head = current_head(repository.root()).await.unwrap();
    assert!(act(repository.root(), WorkspaceOperation::Initialize)
        .await
        .is_err());
    assert_eq!(
        std::fs::read(repository.root().join(".git/config")).unwrap(),
        config
    );
    assert_eq!(current_head(repository.root()).await.unwrap(), head);
    let nested = repository.root().join("nested-folder");
    std::fs::create_dir(&nested).unwrap();
    assert!(workspace_snapshot(&nested).await.is_err());
    assert!(workspace_action(
        &nested,
        WorkspaceAction {
            operation: WorkspaceOperation::Initialize,
            expected_revision: Some("0".repeat(64))
        }
    )
    .await
    .is_err());
    assert!(!nested.join(".git").exists());
    assert_eq!(current_head(repository.root()).await.unwrap(), head);
}

#[tokio::test]
async fn workspace_unreadable_git_metadata_and_invalid_paths_do_not_look_uninitialized() {
    let folder = tempfile::tempdir().unwrap();
    assert!(workspace_snapshot(&folder.path().join("missing"))
        .await
        .is_err());
    std::fs::write(folder.path().join("file.txt"), "content\n").unwrap();
    assert!(workspace_snapshot(&folder.path().join("file.txt"))
        .await
        .is_err());
    std::fs::create_dir(folder.path().join(".git")).unwrap();
    std::fs::write(folder.path().join(".git/keep"), "do not replace\n").unwrap();
    assert!(workspace_snapshot(folder.path()).await.is_err());
    assert!(workspace_action(
        folder.path(),
        WorkspaceAction {
            operation: WorkspaceOperation::Initialize,
            expected_revision: Some("0".repeat(64))
        }
    )
    .await
    .is_err());
    assert_eq!(
        std::fs::read_to_string(folder.path().join(".git/keep")).unwrap(),
        "do not replace\n"
    );
}

#[tokio::test]
async fn workspace_initialize_requires_current_folder_identity_and_serializes_clicks() {
    let parent = tempfile::tempdir().unwrap();
    let folder = parent.path().join("project");
    std::fs::create_dir(&folder).unwrap();
    let old = workspace_snapshot(&folder).await.unwrap().revision;
    std::fs::remove_dir(&folder).unwrap();
    std::fs::create_dir(&folder).unwrap();
    assert_eq!(
        workspace_action(
            &folder,
            WorkspaceAction {
                operation: WorkspaceOperation::Initialize,
                expected_revision: Some(old)
            }
        )
        .await
        .unwrap_err()
        .code,
        "repository_changed"
    );
    assert!(!folder.join(".git").exists());
    let revision = workspace_snapshot(&folder).await.unwrap().revision;
    let (first, second) = tokio::join!(
        workspace_action(
            &folder,
            WorkspaceAction {
                operation: WorkspaceOperation::Initialize,
                expected_revision: Some(revision.clone())
            }
        ),
        workspace_action(
            &folder,
            WorkspaceAction {
                operation: WorkspaceOperation::Initialize,
                expected_revision: Some(revision)
            }
        ),
    );
    assert_ne!(first.is_ok(), second.is_ok());
    let initialized = workspace_snapshot(&folder).await.unwrap();
    assert!(initialized.is_repository && initialized.head.is_none());
    assert!(initialized.files.is_empty());
}

#[tokio::test]
async fn workspace_branch_comparison_patch_uses_requested_immutable_base() {
    let repository = Repository::new().await;
    repository.write("initial.txt", "base\n");
    repository.commit().await;
    let base = current_head(repository.root()).await.unwrap();
    repository.write("first.txt", "first branch commit\n");
    repository.commit().await;
    repository.write("second.txt", "second branch commit\n");
    repository.commit().await;
    let oid = current_head(repository.root()).await.unwrap();
    let patch = workspace_commit_diff(
        repository.root(),
        &WorkspaceCommitDiffRequest {
            oid: oid.clone(),
            path: None,
            base_oid: Some(base.clone()),
        },
    )
    .await
    .unwrap();
    assert!(patch.contains("+first branch commit"));
    assert!(patch.contains("+second branch commit"));
    let file_patch = workspace_commit_diff(
        repository.root(),
        &WorkspaceCommitDiffRequest {
            oid,
            path: Some("first.txt".into()),
            base_oid: Some(base),
        },
    )
    .await
    .unwrap();
    assert!(file_patch.contains("+first branch commit"));
    assert!(!file_patch.contains("second branch commit"));
    assert!(workspace_commit_diff(
        repository.root(),
        &WorkspaceCommitDiffRequest {
            oid: current_head(repository.root()).await.unwrap(),
            path: None,
            base_oid: Some("HEAD".into())
        }
    )
    .await
    .is_err());
}
