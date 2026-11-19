//! Opt-in read-only acceptance probe. Never posts, edits, merges, or changes Git state.
use exec_domain::git::hosting::{self, PullRequestFileRequest, PullRequestPageRequest};
use serde_json::{json, Value};
use std::path::PathBuf;

#[tokio::test]
#[ignore = "requires an explicitly selected repository and an existing signed-in GitHub CLI"]
async fn github_live_snapshot_pages_and_patch_are_readable() {
    let root = PathBuf::from(
        std::env::var("EXEC_SCM_LIVE_REPOSITORY").expect("explicit live repository path"),
    );
    let number = std::env::var("EXEC_SCM_LIVE_PR")
        .expect("explicit live PR number")
        .parse::<u64>()
        .unwrap();
    let current = hosting::snapshot(&root, None)
        .await
        .expect("read current branch hosting metadata");
    assert_eq!(current["provider"], "github");
    assert!(current["repositoryKey"]
        .as_str()
        .is_some_and(|key| !key.is_empty()));
    let snapshot = hosting::snapshot(&root, Some(number))
        .await
        .expect("read selected real PR");
    let key = snapshot["repositoryKey"].as_str().unwrap();
    let request = serde_json::from_value(json!({"cursor":null})).unwrap();
    let catalog = hosting::list(&root, &request, key)
        .await
        .expect("read repository pull request catalog");
    assert!(catalog["items"].is_array());
    assert!(catalog["pageInfo"]["hasNextPage"].is_boolean());
    let pr = &snapshot["pullRequest"];
    assert_eq!(pr["number"].as_u64(), Some(number));
    let head = pr["headRefOid"].as_str().unwrap();
    let mut requests = 0;
    for collection in ["comments", "reviews", "threads", "files", "checks"] {
        assert!(
            pr[collection].is_array(),
            "normalized collection {collection}"
        );
        let mut info = pr["pageInfo"][collection].clone();
        while info["hasNextPage"].as_bool() == Some(true) {
            requests += 1;
            assert!(requests <= 20, "acceptance pagination must stay bounded");
            let request: PullRequestPageRequest = serde_json::from_value(json!({
                "number":number,"collection":collection,"cursor":info["endCursor"],"headOid":head,
            }))
            .unwrap();
            let page = hosting::page(&root, &request, key)
                .await
                .expect("read actual continuation");
            assert!(page["items"].is_array());
            info = page["pageInfo"].clone();
        }
    }
    if let Some(file) = pr["files"].as_array().and_then(|files| files.first()) {
        let request: PullRequestFileRequest =
            serde_json::from_value(json!({"number":number,"path":file["path"],"headOid":head}))
                .unwrap();
        let patch: Value = hosting::file_patch(&root, &request, key)
            .await
            .expect("read actual remote patch");
        assert!(patch["patch"].is_string());
        assert!(patch["tooLarge"].is_boolean());
    }
    println!("Verified GitHub current-branch lookup, PR snapshot, collection cursors, and remote patch without mutations.");
}

#[tokio::test]
#[ignore = "requires an explicitly selected public provider remote and network access"]
async fn provider_live_metadata_and_branch_lookup_are_readable() {
    let remote = std::env::var("EXEC_SCM_LIVE_REMOTE").expect("explicit public provider remote");
    let provider = std::env::var("EXEC_SCM_LIVE_PROVIDER").expect("explicit provider identity");
    assert!(remote.starts_with("https://"));
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let branch = format!("exec-read-only-probe-{}", uuid::Uuid::new_v4());
    assert!(std::process::Command::new("git")
        .arg("-C")
        .arg(root)
        .args(["init", "--quiet", "--initial-branch", &branch])
        .status()
        .unwrap()
        .success());
    assert!(std::process::Command::new("git")
        .arg("-C")
        .arg(root)
        .args(["remote", "add", "origin", &remote])
        .status()
        .unwrap()
        .success());
    let snapshot = hosting::snapshot(root, None)
        .await
        .expect("read actual provider metadata and branch lookup");
    assert_eq!(snapshot["provider"].as_str(), Some(provider.as_str()));
    assert!(snapshot["repositoryKey"]
        .as_str()
        .is_some_and(|key| !key.is_empty()));
    assert!(
        snapshot["pullRequest"].is_null(),
        "a unique local probe branch must not have a remote pull request"
    );
    println!("Verified provider metadata and empty branch lookup using the native adapter without external mutations.");
}
