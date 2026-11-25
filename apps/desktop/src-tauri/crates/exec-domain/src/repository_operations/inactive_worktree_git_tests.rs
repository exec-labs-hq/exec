use super::super::archive_test_support::{git, Fixture};
use super::*;
use crate::operation::OperationManager;

fn linked_worktree() -> (Fixture, Repository, Thread) {
    let fixture = Fixture::new(false);
    let repository = fixture
        .store
        .repository("user-1", "repository-1")
        .unwrap()
        .unwrap();
    let thread = fixture
        .store
        .archived_thread("user-1", "thread-1")
        .unwrap()
        .unwrap();
    std::fs::create_dir_all(fixture.folder.parent().unwrap()).unwrap();
    git(
        &fixture.repository,
        &[
            "worktree",
            "add",
            "-b",
            &thread.branch,
            fixture.folder.to_str().unwrap(),
        ],
    );
    (fixture, repository, thread)
}

async fn check(
    fixture: &Fixture,
    repository: &Repository,
    thread: &Thread,
) -> Result<String, ServiceError> {
    let operations: Arc<dyn Operations> = Arc::new(OperationManager::default());
    let (_sender, cancellation) = OperationCancellation::detached();
    clean_checkpoint_commit(
        &operations,
        "preflight-test",
        repository,
        thread,
        &fixture.folder,
        &cancellation,
    )
    .await
}

fn commit(folder: &Path, title: &str) {
    git(
        folder,
        &[
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "commit",
            "--no-verify",
            "-m",
            title,
        ],
    );
}

#[tokio::test]
async fn preflight_returns_clean_local_head_and_refuses_new_staged_or_unstaged_work() {
    let (fixture, repository, thread) = linked_worktree();
    let original = check(&fixture, &repository, &thread).await.unwrap();
    let file = fixture.folder.join("keep.txt");
    std::fs::write(&file, "new local work").unwrap();
    assert!(check(&fixture, &repository, &thread).await.is_err());
    git(&fixture.folder, &["add", "keep.txt"]);
    assert!(check(&fixture, &repository, &thread).await.is_err());
    commit(&fixture.folder, "my local change");
    let head = check(&fixture, &repository, &thread).await.unwrap();
    assert_ne!(head, original);
    assert_eq!(head, git(&fixture.folder, &["rev-parse", "HEAD"]));
    assert_eq!(git(&fixture.repository, &["rev-parse", "HEAD"]), original);
    std::fs::write(fixture.folder.join("new.txt"), "untracked work").unwrap();
    assert!(check(&fixture, &repository, &thread).await.is_err());
}

#[tokio::test]
async fn preflight_preserves_ignored_data_even_when_git_status_is_empty() {
    let (fixture, repository, thread) = linked_worktree();
    git(
        &fixture.folder,
        &["config", "status.showUntrackedFiles", "no"],
    );
    git(
        &fixture.folder,
        &["config", "core.excludesFile", ".gitignore"],
    );
    std::fs::write(fixture.folder.join(".gitignore"), ".gitignore\n.env\n").unwrap();
    std::fs::write(fixture.folder.join(".env"), "LOCAL_ONLY=preserved").unwrap();
    assert!(git(&fixture.folder, &["status", "--porcelain=v1"]).is_empty());
    assert!(check(&fixture, &repository, &thread).await.is_err());
}

#[tokio::test]
async fn preflight_rejects_assume_unchanged_and_skip_worktree_paths() {
    let (fixture, repository, thread) = linked_worktree();
    git(
        &fixture.folder,
        &["update-index", "--assume-unchanged", "keep.txt"],
    );
    std::fs::write(fixture.folder.join("keep.txt"), "hidden local work").unwrap();
    assert!(git(&fixture.folder, &["status", "--porcelain=v1"]).is_empty());
    assert!(check(&fixture, &repository, &thread).await.is_err());
    git(
        &fixture.folder,
        &["update-index", "--no-assume-unchanged", "keep.txt"],
    );
    git(
        &fixture.folder,
        &["update-index", "--skip-worktree", "keep.txt"],
    );
    assert!(git(&fixture.folder, &["status", "--porcelain=v1"]).is_empty());
    assert!(check(&fixture, &repository, &thread).await.is_err());
}

#[tokio::test]
async fn preflight_rejects_a_locked_checkout_and_a_detached_head() {
    let (fixture, repository, thread) = linked_worktree();
    let target = fixture.folder.to_str().unwrap();
    git(
        &fixture.repository,
        &["worktree", "lock", "--reason", "protected", target],
    );
    assert!(check(&fixture, &repository, &thread).await.is_err());
    git(&fixture.repository, &["worktree", "unlock", target]);
    git(&fixture.folder, &["switch", "--detach"]);
    assert!(check(&fixture, &repository, &thread).await.is_err());
}

#[tokio::test]
async fn preflight_rejects_even_a_clean_ignored_submodule() {
    let (fixture, repository, thread) = linked_worktree();
    let nested = Fixture::new(false);
    git(
        &fixture.folder,
        &[
            "-c",
            "protocol.file.allow=always",
            "submodule",
            "add",
            nested.repository.to_str().unwrap(),
            "nested",
        ],
    );
    commit(&fixture.folder, "add local test submodule");
    git(
        &fixture.folder,
        &["config", "submodule.nested.ignore", "all"],
    );
    assert!(git(&fixture.folder, &["status", "--porcelain=v1"]).is_empty());
    assert!(check(&fixture, &repository, &thread).await.is_err());
}

#[test]
fn truncated_or_nonsecondary_worktree_listing_cannot_qualify() {
    let oid = "1".repeat(40);
    let branch = "refs/heads/work";
    let primary = format!("worktree /checkout\0HEAD {oid}\0branch {branch}\0\0");
    assert!(registered_head(&primary, Path::new("/checkout"), branch).is_none());
    let valid = format!("worktree /primary\0HEAD {oid}\0branch refs/heads/main\0\0{primary}");
    assert_eq!(
        registered_head(&valid, Path::new("/checkout"), branch),
        Some(oid.as_str())
    );
    assert!(
        registered_head(valid.trim_end_matches('\0'), Path::new("/checkout"), branch).is_none()
    );
    let prunable = valid.strip_suffix('\0').unwrap().to_string() + "prunable gone\0\0";
    assert!(registered_head(&prunable, Path::new("/checkout"), branch).is_none());
}
