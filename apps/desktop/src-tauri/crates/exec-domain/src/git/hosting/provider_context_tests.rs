use super::*;
use crate::git::workspace_tests::Repository;

#[tokio::test]
async fn deferred_providers_are_blocked_before_credentials_and_repository_actions() {
    let repository = Repository::new().await;
    for remote in [
        "https://gitlab.com/example/project.git",
        "https://bitbucket.org/example/project.git",
        "https://dev.azure.com/example/team/_git/project",
        "https://gitea.com/example/project.git",
        "https://codeberg.org/example/project.git",
    ] {
        repository
            .git(&["config", "remote.origin.url", remote])
            .await;
        let error = Context::new(repository.root(), Some("old-repository-key"))
            .await
            .err()
            .expect("deferred provider must be unavailable");
        assert_eq!(error.code, "provider_not_enabled", "{remote}");
    }
}

#[tokio::test]
async fn create_rechecks_branch_even_when_checkout_keeps_the_same_commit() {
    let repository = Repository::new().await;
    repository.write("file.txt", "initial\n");
    repository.commit().await;
    let snapshot = crate::git::workspace_snapshot(repository.root())
        .await
        .unwrap();
    let request = serde_json::from_value(serde_json::json!({
        "kind":"create", "headOid":snapshot.head.unwrap(), "title":"Example",
        "body":"", "base":"main", "draft":false,
    }))
    .unwrap();
    let context = Context {
        repo: identity::parse_remote("https://github.com/example/project", None).unwrap(),
        github: None,
        client: None,
        branch: "main".into(),
        budget: Budget::new(),
    };
    context
        .validate_create(repository.root(), &request)
        .await
        .unwrap();
    repository.git(&["checkout", "-qb", "another-branch"]).await;
    let error = context
        .validate_create(repository.root(), &request)
        .await
        .unwrap_err();
    assert_eq!(error.code, "provider_stale_head");
}
