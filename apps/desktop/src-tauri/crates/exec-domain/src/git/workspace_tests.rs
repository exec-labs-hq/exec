use std::path::Path;

use super::*;

pub(super) struct Repository(tempfile::TempDir);

impl Repository {
    pub(super) async fn new() -> Self {
        let repository = Self(tempfile::tempdir().unwrap());
        repository.git(&["init", "-q", "-b", "main"]).await;
        repository.git(&["config", "user.name", "Exec Tests"]).await;
        repository
            .git(&["config", "user.email", "test@exec.local"])
            .await;
        repository
    }

    pub(super) fn root(&self) -> &Path {
        self.0.path()
    }

    pub(super) fn write(&self, name: &str, content: &str) {
        std::fs::write(self.root().join(name), content).unwrap();
    }

    pub(super) async fn git(&self, args: &[&str]) {
        git(self.root(), args).await.unwrap();
    }

    pub(super) async fn action(
        &self,
        operation: WorkspaceOperation,
    ) -> Result<(), crate::reliability::ServiceError> {
        let snapshot = workspace_snapshot(self.root()).await.unwrap();
        workspace_action(
            self.root(),
            WorkspaceAction {
                operation,
                expected_revision: Some(snapshot.revision),
            },
        )
        .await
    }

    pub(super) async fn commit(&self) {
        self.git(&["add", "."]).await;
        self.git(&["commit", "-qm", "Initial commit"]).await;
    }
}

#[tokio::test]
async fn workspace_unborn_literal_stage_unstage_and_commit_preserve_other_files() {
    let repository = Repository::new().await;
    repository.write("*.txt", "literal\n");
    repository.write("other.txt", "other\n");
    let initial = workspace_snapshot(repository.root()).await.unwrap();
    assert_eq!(initial.branch.as_deref(), Some("main"));
    assert!(initial.head.is_none());
    assert_eq!(initial.files.len(), 2);

    repository
        .action(WorkspaceOperation::Stage {
            paths: vec!["*.txt".into()],
        })
        .await
        .unwrap();
    let staged = workspace_snapshot(repository.root()).await.unwrap();
    assert_eq!(staged.files[0].index_status, "A");
    assert_eq!(staged.files[1].index_status, "?");
    repository
        .action(WorkspaceOperation::Unstage {
            paths: vec!["*.txt".into()],
        })
        .await
        .unwrap();
    assert_eq!(
        std::fs::read_to_string(repository.root().join("*.txt")).unwrap(),
        "literal\n"
    );
    repository
        .action(WorkspaceOperation::Stage {
            paths: vec!["*.txt".into()],
        })
        .await
        .unwrap();
    repository
        .action(WorkspaceOperation::Commit {
            message: "Add literal filename".into(),
        })
        .await
        .unwrap();
    let committed = workspace_snapshot(repository.root()).await.unwrap();
    assert!(committed.head.is_some());
    assert_eq!(committed.commits[0].subject, "Add literal filename");
    assert_eq!(committed.files.len(), 1);
    assert_eq!(committed.files[0].path, "other.txt");
}

#[tokio::test]
async fn workspace_preserves_partial_staging_and_rejects_stale_discard() {
    let repository = Repository::new().await;
    repository.write("file.txt", "before\n");
    repository.commit().await;
    repository.write("file.txt", "staged\n");
    repository
        .action(WorkspaceOperation::Stage {
            paths: vec!["file.txt".into()],
        })
        .await
        .unwrap();
    repository.write("file.txt", "working tree\n");
    let snapshot = workspace_snapshot(repository.root()).await.unwrap();
    assert_eq!(snapshot.files[0].index_status, "M");
    assert_eq!(snapshot.files[0].worktree_status, "M");
    assert!(workspace_diff(repository.root(), "file.txt", true)
        .await
        .unwrap()
        .contains("+staged"));
    assert!(workspace_diff(repository.root(), "file.txt", false)
        .await
        .unwrap()
        .contains("+working tree"));

    repository.write("file.txt", "newer editor save\n");
    let stale = workspace_action(
        repository.root(),
        WorkspaceAction {
            operation: WorkspaceOperation::Discard {
                paths: vec!["file.txt".into()],
            },
            expected_revision: Some(snapshot.revision),
        },
    )
    .await
    .unwrap_err();
    assert_eq!(stale.code, "repository_changed");
    repository
        .action(WorkspaceOperation::Discard {
            paths: vec!["file.txt".into()],
        })
        .await
        .unwrap();
    assert_eq!(
        std::fs::read_to_string(repository.root().join("file.txt")).unwrap(),
        "staged\n"
    );
}

#[tokio::test]
async fn workspace_untracked_discard_is_refused_and_diff_is_available() {
    let repository = Repository::new().await;
    repository.write("new file.txt", "new content\n");
    let diff = workspace_diff(repository.root(), "new file.txt", false)
        .await
        .unwrap();
    assert!(diff.contains("+new content"));
    let error = repository
        .action(WorkspaceOperation::Discard {
            paths: vec!["new file.txt".into()],
        })
        .await
        .unwrap_err();
    assert_eq!(error.code, "invalid_input");
    assert!(repository.root().join("new file.txt").exists());
    assert!(workspace_diff(repository.root(), "../outside", false)
        .await
        .is_err());
}

#[tokio::test]
async fn workspace_rename_unstage_includes_both_index_paths() {
    let repository = Repository::new().await;
    repository.write("old.txt", "one\ntwo\n");
    repository.commit().await;
    repository.git(&["mv", "old.txt", "new.txt"]).await;
    let snapshot = workspace_snapshot(repository.root()).await.unwrap();
    assert_eq!(snapshot.files[0].previous_path.as_deref(), Some("old.txt"));
    repository
        .action(WorkspaceOperation::Unstage {
            paths: vec!["new.txt".into()],
        })
        .await
        .unwrap();
    assert!(workspace_diff(repository.root(), "new.txt", true)
        .await
        .unwrap()
        .is_empty());
    assert!(workspace_diff(repository.root(), "old.txt", true)
        .await
        .unwrap()
        .is_empty());
    assert!(repository.root().join("new.txt").exists());
}

#[tokio::test]
async fn workspace_branch_stash_and_linked_worktree_inspection() {
    let repository = Repository::new().await;
    repository.write("file.txt", "base\n");
    repository.commit().await;
    repository
        .action(WorkspaceOperation::CreateBranch {
            branch: "feature/test".into(),
        })
        .await
        .unwrap();
    assert_eq!(
        workspace_snapshot(repository.root())
            .await
            .unwrap()
            .branch
            .as_deref(),
        Some("feature/test")
    );
    repository.write("file.txt", "changed\n");
    repository
        .action(WorkspaceOperation::StashSave {
            message: "Keep my work".into(),
        })
        .await
        .unwrap();
    let snapshot = workspace_snapshot(repository.root()).await.unwrap();
    assert!(snapshot.files.is_empty());
    assert_eq!(snapshot.stashes[0].reference, "stash@{0}");
    repository
        .action(WorkspaceOperation::StashApply {
            reference: "stash@{0}".into(),
        })
        .await
        .unwrap();
    assert_eq!(
        std::fs::read_to_string(repository.root().join("file.txt")).unwrap(),
        "changed\n"
    );

    let linked = tempfile::tempdir().unwrap();
    let linked_path = linked.path().join("linked");
    repository
        .git(&[
            "worktree",
            "add",
            "-q",
            linked_path.to_str().unwrap(),
            "main",
        ])
        .await;
    let linked_snapshot = workspace_snapshot(&linked_path).await.unwrap();
    assert_eq!(linked_snapshot.branch.as_deref(), Some("main"));
    assert!(linked_snapshot
        .branches
        .iter()
        .any(|branch| branch.name == "feature/test"));
    assert!(workspace_snapshot(&repository.root().join(".git"))
        .await
        .is_err());
}

#[tokio::test]
async fn workspace_tracks_conflicts_and_can_abort_merge() {
    let repository = Repository::new().await;
    repository.write("file.txt", "base\n");
    repository.commit().await;
    repository.git(&["checkout", "-qb", "other"]).await;
    repository.write("file.txt", "other\n");
    repository.commit().await;
    repository.git(&["checkout", "-q", "main"]).await;
    repository.write("file.txt", "main\n");
    repository.commit().await;
    assert!(git(repository.root(), &["merge", "other"]).await.is_err());
    let snapshot = workspace_snapshot(repository.root()).await.unwrap();
    assert_eq!(snapshot.operation.as_deref(), Some("merge"));
    assert_eq!(snapshot.files[0].index_status, "U");
    repository
        .action(WorkspaceOperation::AbortOperation)
        .await
        .unwrap();
    assert!(workspace_snapshot(repository.root())
        .await
        .unwrap()
        .operation
        .is_none());
}

#[test]
fn workspace_action_wire_shape_is_flat_and_strictly_typed() {
    let action: WorkspaceAction = serde_json::from_value(serde_json::json!({
        "kind": "stage", "paths": ["src/file.ts"], "expectedRevision": "revision"
    }))
    .unwrap();
    assert_eq!(action.expected_revision.as_deref(), Some("revision"));
    assert!(matches!(action.operation, WorkspaceOperation::Stage { .. }));
    assert!(serde_json::from_value::<WorkspaceAction>(
        serde_json::json!({"kind": "execute", "command": "anything"})
    )
    .is_err());
}
