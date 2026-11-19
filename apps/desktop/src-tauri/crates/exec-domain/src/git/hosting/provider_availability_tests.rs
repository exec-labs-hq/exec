use super::*;
use crate::git::{workspace_tests::Repository, WorkspaceOperation};
use serde_json::json;

const DEFERRED_REMOTES: &[(&str, Option<&str>)] = &[
    ("https://gitlab.com/example/project.git", None),
    ("https://bitbucket.org/example/project.git", None),
    ("https://dev.azure.com/example/team/_git/project", None),
    ("https://gitea.com/example/project.git", None),
    ("https://codeberg.org/example/project.git", None),
    (
        "https://git.example.test/example/project.git",
        Some("gitlab"),
    ),
    (
        "https://forge.example.test/example/project.git",
        Some("gitea"),
    ),
];

#[tokio::test]
async fn every_hosted_entry_point_defers_non_github_providers_even_with_a_valid_key() {
    let repository = Repository::new().await;
    for (remote, hint) in DEFERRED_REMOTES {
        repository
            .git(&["config", "remote.origin.url", remote])
            .await;
        repository
            .git(&["config", "exec.hostingProvider", hint.unwrap_or("")])
            .await;
        let repo = providers::identity::parse_remote(remote, *hint).unwrap();
        let key = format!(
            "{}|{}|{}",
            repo.provider.name(),
            repo.web_base,
            repo.repository_label()
        );
        let root = repository.root();
        let page_request = serde_json::from_value(json!({
            "number":1,"collection":"comments","cursor":"next",
        }))
        .unwrap();
        let file_request = serde_json::from_value(json!({
            "number":1,"path":"file.txt","headOid":"a".repeat(40),
        }))
        .unwrap();
        let action_request = serde_json::from_value(json!({
            "kind":"comment","number":1,"body":"Must not be sent",
        }))
        .unwrap();
        let results = [
            snapshot(root, Some(1)).await,
            list(root, &PullRequestListRequest { cursor: None }, &key).await,
            page(root, &page_request, &key).await,
            file_patch(root, &file_request, &key).await,
            check_log(
                root,
                &PullRequestCheckLogRequest {
                    number: 1,
                    run_id: 1,
                },
                &key,
            )
            .await,
            action(root, &action_request, &key).await,
            advanced_action(root, &PullRequestAdvancedAction::Draft { number: 1 }, &key).await,
        ];
        for result in results {
            assert_eq!(result.unwrap_err().code, "provider_not_enabled", "{remote}");
        }
    }
}

#[tokio::test]
async fn deferred_hosting_does_not_disable_local_git() {
    let repository = Repository::new().await;
    repository.write("file.txt", "local work\n");
    for (remote, _) in DEFERRED_REMOTES {
        repository
            .git(&["config", "remote.origin.url", remote])
            .await;
        let snapshot = crate::git::workspace_snapshot(repository.root())
            .await
            .unwrap();
        assert!(snapshot.is_repository && snapshot.has_remote);
        assert_eq!(snapshot.files.len(), 1);
    }
    repository
        .action(WorkspaceOperation::Stage {
            paths: vec!["file.txt".into()],
        })
        .await
        .unwrap();
    repository
        .action(WorkspaceOperation::Commit {
            message: "Keep local work available".into(),
        })
        .await
        .unwrap();
    let snapshot = crate::git::workspace_snapshot(repository.root())
        .await
        .unwrap();
    assert!(snapshot.head.is_some());
    assert!(snapshot.files.is_empty());
}
