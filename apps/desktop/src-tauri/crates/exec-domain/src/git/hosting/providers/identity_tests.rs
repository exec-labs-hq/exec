use super::identity::{encode, query};
use super::identity::{parse_remote, Provider};
use crate::git::hosting::provider_context::require_key;

#[test]
fn provider_remotes_are_normalized_without_guessing_unknown_servers() {
    assert_eq!(encode("My Project"), "My%20Project");
    assert_eq!(encode("feature/a+b"), "feature%2Fa%2Bb");
    assert_eq!(
        query("pulls", &[("branch", "a b".into())]),
        "pulls?branch=a+b"
    );
    for (remote, provider, label) in [
        (
            "git@github.com:owner/repo.git",
            Provider::Github,
            "owner/repo",
        ),
        (
            "https://gitlab.com/group/sub/repo.git",
            Provider::Gitlab,
            "group/sub/repo",
        ),
        (
            "ssh://git@bitbucket.org/workspace/repo.git",
            Provider::Bitbucket,
            "workspace/repo",
        ),
        (
            "git@ssh.dev.azure.com:v3/org/My%20Project/repo",
            Provider::AzureDevops,
            "org/My Project/repo",
        ),
        (
            "https://org.visualstudio.com/project/_git/repo",
            Provider::AzureDevops,
            "org/project/repo",
        ),
        (
            "https://dev.azure.com/org/project/_git/repo",
            Provider::AzureDevops,
            "org/project/repo",
        ),
        (
            "https://codeberg.org/owner/repo.git",
            Provider::Gitea,
            "owner/repo",
        ),
    ] {
        let identity = parse_remote(remote, None).unwrap();
        assert_eq!(identity.provider, provider);
        assert_eq!(identity.repository_label(), label);
        assert!(identity.api_base.starts_with("https://"));
        assert!(identity.api_base.ends_with('/'));
    }
    assert!(parse_remote("https://git.example.test/group/repo", None).is_err());
    assert_eq!(
        parse_remote("https://git.example.test/group/repo", Some("gitlab"))
            .unwrap()
            .provider,
        Provider::Gitlab
    );
    for remote in [
        "http://gitlab.com/group/repo",
        "https://user:token@gitea.com/group/repo",
        "https://github.com/owner/repo?token=secret",
        "https://gitlab.com/group/%2e%2e/repo",
        "https://bitbucket.org/owner/repo/extra",
    ] {
        assert!(
            parse_remote(remote, None).is_err(),
            "invalid remote must not gain authority"
        );
    }
}

#[test]
fn repository_keys_fence_provider_host_and_fork_target_changes() {
    let repo = parse_remote("https://github.com/origin/repo", None).unwrap();
    let key = "github|https://github.com/origin/repo|upstream/repo";
    assert!(require_key(Some(key), &repo, "upstream/repo").is_ok());
    assert!(require_key(Some(key), &repo, "foreign/repo").is_err());
    let other = parse_remote("https://gitlab.com/origin/repo", None).unwrap();
    assert!(require_key(Some(key), &other, "upstream/repo").is_err());
    assert!(require_key(Some(""), &repo, "upstream/repo").is_err());
}
