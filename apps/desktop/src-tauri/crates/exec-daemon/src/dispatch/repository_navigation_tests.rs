use super::*;
use exec_domain::store::test_support::store_with_conversation;
use serde_json::json;
use std::process::Command;

#[test]
fn repository_user_navigation_missing_paths_cannot_prove_checkout_identity() {
    let root = tempfile::tempdir().unwrap();
    let missing = root.path().join("removed-git-directory");
    assert!(!same_existing_path(&missing, &missing));
    assert!(!same_existing_path(root.path(), &missing));
    assert!(same_existing_path(root.path(), root.path()));
}

#[test]
fn repository_user_navigation_cannot_accept_renderer_account_or_timestamp() {
    assert!(decode::<ResolveArgs>(json!({"repository_id":"repo","user_id":"foreign"})).is_err());
    assert!(decode::<RecordArgs>(
        json!({"repository_id":"repo","thread_id":"thread","selected_at_ms":1})
    )
    .is_err());
}

#[test]
fn repository_user_navigation_rechecks_real_checkout_identity() {
    let store = store_with_conversation();
    let directory = tempfile::tempdir().unwrap();
    let repo = directory.path().join("repo");
    let checkout = directory.path().join("worktree");
    let git = |cwd: &Path, args: &[&str]| {
        assert!(Command::new("git")
            .arg("-C")
            .arg(cwd)
            .args(args)
            .status()
            .unwrap()
            .success())
    };
    std::fs::create_dir(&repo).unwrap();
    git(&repo, &["init", "--quiet"]);
    git(
        &repo,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=t@example.test",
            "commit",
            "--quiet",
            "--allow-empty",
            "-m",
            "initial",
        ],
    );
    git(
        &repo,
        &[
            "worktree",
            "add",
            "--quiet",
            "-b",
            "selected",
            checkout.to_str().unwrap(),
        ],
    );
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE repositories SET path=?1 WHERE id='repository-1'",
            [repo.to_str().unwrap()],
        )
        .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE threads SET worktree_path=?1,branch='selected' WHERE id='thread-1'",
            [checkout.to_str().unwrap()],
        )
        .unwrap();
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let thread = store.thread("user-1", "thread-1").unwrap().unwrap();
    assert!(runtime
        .block_on(checkout_matches(&store, "user-1", &thread))
        .unwrap());
    let mut wrong = thread.clone();
    wrong.branch = "different".into();
    assert!(!runtime
        .block_on(checkout_matches(&store, "user-1", &wrong))
        .unwrap());
    wrong.worktree_path = directory.path().join("missing").to_str().unwrap().into();
    assert!(!runtime
        .block_on(checkout_matches(&store, "user-1", &wrong))
        .unwrap());
    assert!(!runtime
        .block_on(checkout_matches(&store, "foreign", &thread))
        .unwrap());
}
