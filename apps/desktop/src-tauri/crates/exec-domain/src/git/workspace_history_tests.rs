use super::workspace_tests::Repository;
use super::*;

#[tokio::test]
async fn workspace_history_pages_pin_head_and_include_parent_edges() {
    let repository = Repository::new().await;
    let empty = workspace_history(
        repository.root(),
        &WorkspaceHistoryRequest {
            skip: 0,
            limit: 2,
            all_refs: false,
            expected_head: None,
        },
    )
    .await
    .unwrap();
    assert!(empty.commits.is_empty() && empty.head.is_none() && !empty.has_more);
    assert!(workspace_history(
        repository.root(),
        &WorkspaceHistoryRequest {
            skip: 0,
            limit: 2,
            all_refs: true,
            expected_head: None,
        }
    )
    .await
    .unwrap()
    .commits
    .is_empty());
    for number in 1..=3 {
        repository.write("file.txt", &format!("commit {number}\n"));
        repository.commit().await;
    }
    let first = workspace_history(
        repository.root(),
        &WorkspaceHistoryRequest {
            skip: 0,
            limit: 2,
            all_refs: false,
            expected_head: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(first.commits.len(), 2);
    assert!(first.has_more);
    assert_eq!(first.commits[0].parents, vec![first.commits[1].oid.clone()]);
    let last = workspace_history(
        repository.root(),
        &WorkspaceHistoryRequest {
            skip: 2,
            limit: 2,
            all_refs: false,
            expected_head: first.head.clone(),
        },
    )
    .await
    .unwrap();
    assert_eq!(last.commits.len(), 1);
    assert!(!last.has_more);
    assert!(last.commits[0].parents.is_empty());
    assert_ne!(last.commits[0].oid, first.commits[0].oid);
    let patch = workspace_commit_diff(
        repository.root(),
        &WorkspaceCommitDiffRequest {
            oid: last.commits[0].oid.clone(),
            path: Some("file.txt".into()),
            base_oid: None,
        },
    )
    .await
    .unwrap();
    assert!(patch.contains("+commit 1"));
    repository.write("file.txt", "new commit\n");
    repository.commit().await;
    let stale = workspace_history(
        repository.root(),
        &WorkspaceHistoryRequest {
            skip: 2,
            limit: 2,
            all_refs: false,
            expected_head: first.head,
        },
    )
    .await
    .unwrap_err();
    assert_eq!(stale.code, "repository_changed");
}

#[tokio::test]
async fn workspace_compare_freezes_oids_and_preserves_rename_paths() {
    let repository = Repository::new().await;
    repository.write("old\tname.txt", "one\ntwo\n");
    repository.commit().await;
    let base = current_head(repository.root()).await.unwrap();
    repository.git(&["checkout", "-qb", "feature"]).await;
    repository
        .git(&["mv", "old\tname.txt", "new\nname.txt"])
        .await;
    repository.commit().await;
    let head = current_head(repository.root()).await.unwrap();
    repository.write("not-committed.txt", "this is excluded\n");
    let comparison = workspace_compare(
        repository.root(),
        &WorkspaceCompareRequest {
            base: "main".into(),
        },
    )
    .await
    .unwrap();
    assert_eq!(comparison.base_oid, base);
    assert_eq!(comparison.merge_base, base);
    assert_eq!(comparison.head_oid, head);
    assert_eq!(comparison.files.len(), 1);
    assert_eq!(comparison.files[0].status, 'R');
    assert_eq!(comparison.files[0].path, "new\nname.txt");
    assert_eq!(
        comparison.files[0].previous_path.as_deref(),
        Some("old\tname.txt")
    );
    assert!(workspace_compare(
        repository.root(),
        &WorkspaceCompareRequest {
            base: "--unsafe".into()
        }
    )
    .await
    .is_err());
}

#[tokio::test]
async fn workspace_history_all_refs_and_input_bounds() {
    let repository = Repository::new().await;
    repository.write("file.txt", "base\n");
    repository.commit().await;
    repository.git(&["checkout", "-qb", "other"]).await;
    repository.write("file.txt", "other branch\n");
    repository.commit().await;
    repository.git(&["checkout", "-q", "main"]).await;
    let page = workspace_history(
        repository.root(),
        &WorkspaceHistoryRequest {
            skip: 0,
            limit: 100,
            all_refs: true,
            expected_head: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(page.commits.len(), 2);
    assert!(workspace_history(
        repository.root(),
        &WorkspaceHistoryRequest {
            skip: 10_001,
            limit: 100,
            all_refs: false,
            expected_head: None,
        }
    )
    .await
    .is_err());
    assert!(workspace_history(
        repository.root(),
        &WorkspaceHistoryRequest {
            skip: 0,
            limit: 101,
            all_refs: false,
            expected_head: None,
        }
    )
    .await
    .is_err());
    assert!(workspace_commit_diff(
        repository.root(),
        &WorkspaceCommitDiffRequest {
            oid: "HEAD".into(),
            path: None,
            base_oid: None,
        }
    )
    .await
    .is_err());
    assert!(workspace_commit_diff(
        repository.root(),
        &WorkspaceCommitDiffRequest {
            oid: page.commits[0].oid.clone(),
            path: Some("../secret".into()),
            base_oid: None,
        }
    )
    .await
    .is_err());
}
