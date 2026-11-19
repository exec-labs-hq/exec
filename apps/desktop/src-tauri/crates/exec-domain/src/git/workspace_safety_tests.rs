use super::workspace_tests::Repository;
use super::*;

#[tokio::test]
async fn workspace_unborn_unstage_preserves_edits_after_staging() {
    let repository = Repository::new().await;
    repository.write("file.txt", "staged\n");
    repository
        .action(WorkspaceOperation::Stage {
            paths: vec!["file.txt".into()],
        })
        .await
        .unwrap();
    repository.write("file.txt", "edited after staging\n");
    repository
        .action(WorkspaceOperation::Unstage {
            paths: vec!["file.txt".into()],
        })
        .await
        .unwrap();
    let snapshot = workspace_snapshot(repository.root()).await.unwrap();
    assert_eq!(snapshot.files[0].index_status, "?");
    assert_eq!(
        std::fs::read_to_string(repository.root().join("file.txt")).unwrap(),
        "edited after staging\n"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn workspace_cancelled_waiter_retains_linked_worktree_mutation_owner() {
    use std::os::unix::fs::PermissionsExt;
    use std::time::Duration;

    let repository = Repository::new().await;
    repository.write("file.txt", "base\n");
    repository.commit().await;
    let linked = tempfile::tempdir().unwrap();
    let linked_path = linked.path().join("worktree");
    repository
        .git(&[
            "worktree",
            "add",
            "-qb",
            "linked",
            linked_path.to_str().unwrap(),
        ])
        .await;
    let linked_snapshot = workspace_snapshot(&linked_path).await.unwrap();
    repository.write("file.txt", "committed after cancellation\n");
    repository
        .action(WorkspaceOperation::Stage {
            paths: vec!["file.txt".into()],
        })
        .await
        .unwrap();
    let hook_dir = repository.root().join(".git/hooks");
    let hook = hook_dir.join("pre-commit");
    // A real Git child remains inside its hook until released. No global
    // environment or executable replacement can affect concurrent test cases.
    std::fs::write(&hook, "#!/usr/bin/env python3\nfrom pathlib import Path\nimport time\nroot = Path(__file__).parent\n(root / 'entered').write_text('yes')\nwhile not (root / 'release').exists():\n    time.sleep(0.01)\n").unwrap();
    std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o700)).unwrap();
    let revision = workspace_snapshot(repository.root())
        .await
        .unwrap()
        .revision;
    let root = repository.root().to_owned();
    let waiter = tokio::spawn(async move {
        workspace_action(
            &root,
            WorkspaceAction {
                operation: WorkspaceOperation::Commit {
                    message: "Cancelled waiter still owns commit".into(),
                },
                expected_revision: Some(revision),
            },
        )
        .await
    });
    tokio::time::timeout(Duration::from_secs(5), async {
        while !hook_dir.join("entered").exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    waiter.abort();
    let busy = workspace_action(
        &linked_path,
        WorkspaceAction {
            operation: WorkspaceOperation::CreateBranch {
                branch: "must-wait".into(),
            },
            expected_revision: Some(linked_snapshot.revision),
        },
    )
    .await
    .unwrap_err();
    std::fs::write(hook_dir.join("release"), "yes").unwrap();
    assert_eq!(busy.code, "repository_busy");
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let message = git(repository.root(), &["log", "-1", "--format=%s"])
                .await
                .unwrap();
            if message == "Cancelled waiter still owns commit" {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    // The process has completed, so admission must become available again.
    repository
        .action(WorkspaceOperation::CreateBranch {
            branch: "after-cancelled-waiter".into(),
        })
        .await
        .unwrap();
}

#[tokio::test]
async fn workspace_rejects_directory_pathspec_and_missing_revision() {
    let repository = Repository::new().await;
    std::fs::create_dir(repository.root().join("src")).unwrap();
    repository.write("src/one.txt", "one\n");
    repository.write("src/two.txt", "two\n");
    assert!(repository
        .action(WorkspaceOperation::Stage {
            paths: vec!["src".into()]
        })
        .await
        .is_err());
    let error = workspace_action(
        repository.root(),
        WorkspaceAction {
            operation: WorkspaceOperation::Stage {
                paths: vec!["src/one.txt".into()],
            },
            expected_revision: None,
        },
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "repository_changed");
    let snapshot = workspace_snapshot(repository.root()).await.unwrap();
    assert!(snapshot.files.iter().all(|file| file.index_status == "?"));
}

#[test]
fn workspace_mutation_policy_allows_silent_network_and_hook_operations_beyond_ten_seconds() {
    use std::time::Duration;

    let remaining = Duration::from_secs(32);
    let status = workspace_process::command_policy(&["status", "--porcelain=v2"], remaining);
    assert_eq!(status.inactivity_timeout, Duration::from_secs(10));

    for args in [
        &["push"][..],
        &["pull", "--ff-only"][..],
        &["fetch", "--prune"][..],
        &["-c", "core.editor=true", "commit", "-m", "msg"][..],
    ] {
        let policy = workspace_process::command_policy(args, remaining);
        assert_eq!(
            policy.inactivity_timeout,
            Duration::from_secs(30),
            "{args:?}"
        );
        assert_eq!(policy.hard_timeout, Duration::from_secs(30), "{args:?}");
    }
}
