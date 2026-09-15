use std::collections::HashMap;
use std::path::{Path, PathBuf};

use super::*;

struct TestRepository(PathBuf);

impl TestRepository {
    async fn new() -> Self {
        let path = std::env::temp_dir().join(format!("exec-git-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        let repository = Self(path);
        repository.git(&["init", "-q"]).await;
        repository
            .git(&["config", "user.email", "git-tests@exec.local"])
            .await;
        repository
            .git(&["config", "user.name", "Exec Git Tests"])
            .await;
        repository
    }

    async fn git(&self, args: &[&str]) {
        git(&self.0, args).await.unwrap();
    }

    fn write(&self, path: &str, content: &str) {
        let path = self.0.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, content).unwrap();
    }
}

impl Drop for TestRepository {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn parses_status_and_numstat_without_filesystem_io() {
    let counts = parse_numstat("3\t1\tsrc/main.rs\0");
    let changes = parse_status(" M src/main.rs\0?? new.txt\0", &counts);
    assert_eq!(changes[0].path, "new.txt");
    assert_eq!(changes[0].status, 'U');
    assert_eq!(changes[1].additions, 3);
    assert_eq!(changes[1].deletions, 1);
}

#[test]
fn validates_refs_and_relative_paths() {
    assert!(safe_git_ref("main").is_ok());
    assert!(safe_git_ref("--evil").is_err());
    assert!(safe_branch_name("release/2026.08").is_ok());
    assert!(safe_branch_name("main^{commit}").is_err());
    assert!(safe_branch_name("topic..main").is_err());
    assert!(safe_relative_path("src/main.rs").is_ok());
    assert!(safe_relative_path("../secret").is_err());
    assert!(safe_relative_path("/tmp/secret").is_err());
}

#[tokio::test]
async fn repository_fingerprint_detects_a_plan_session_write() {
    let repository = TestRepository::new().await;
    repository.write("README.md", "before\n");
    repository.git(&["add", "README.md"]).await;
    repository.git(&["commit", "-qm", "initial"]).await;

    let before = repository_fingerprint(&repository.0).await.unwrap();
    repository.write("README.md", "after\n");
    let after = repository_fingerprint(&repository.0).await.unwrap();

    assert_ne!(before, after);
}

#[test]
fn parses_nul_delimited_git_records_without_losing_rename_counts() {
    let counts = parse_numstat("3\t1\tsrc/a b.rs\x001\t0\t\x00old name.txt\x00new name.txt\x00");
    assert_eq!(counts.get("src/a b.rs"), Some(&(3, 1)));
    assert_eq!(counts.get("new name.txt"), Some(&(1, 0)));

    let changes = parse_status(
        " M src/a b.rs\0RM new name.txt\0old name.txt\0?? notes\t2026.txt\0",
        &counts,
    );
    assert_eq!(changes.len(), 3);
    assert_eq!(changes[0].path, "new name.txt");
    assert_eq!(changes[0].status, 'R');
    assert_eq!(changes[0].additions, 1);
    assert_eq!(changes[1].path, "notes\t2026.txt");
    assert_eq!(changes[1].status, 'U');
    assert_eq!(changes[2].path, "src/a b.rs");
    assert_eq!(changes[2].deletions, 1);
}

#[tokio::test]
async fn real_repository_status_preserves_counts_and_arbitrary_file_names() {
    let repository = TestRepository::new().await;
    repository.write("package.json", "{\n  \"name\": \"before\"\n}\n");
    repository.write("old name.txt", "one\ntwo\n");
    repository.write("staged.txt", "before\n");
    repository.git(&["add", "."]).await;
    repository.git(&["commit", "-qm", "initial"]).await;

    repository.write("package.json", "{\n  \"name\": \"after\"\n}\nextra\n");
    repository
        .git(&["mv", "old name.txt", "new name.txt"])
        .await;
    repository.write("new name.txt", "one\ntwo\nthree\n");
    repository.write("staged.txt", "before\nafter\n");
    repository.git(&["add", "staged.txt"]).await;
    repository.write("notes\t2026.txt", "first\nsecond\n");

    let changes = git_status_at(&repository.0).await.unwrap();
    let by_path = changes
        .into_iter()
        .map(|change| (change.path.clone(), change))
        .collect::<HashMap<_, _>>();

    assert_eq!(by_path["package.json"].status, 'M');
    assert_eq!(by_path["package.json"].additions, 2);
    assert_eq!(by_path["package.json"].deletions, 1);
    assert_eq!(by_path["new name.txt"].status, 'R');
    assert_eq!(
        by_path["new name.txt"].previous_path.as_deref(),
        Some("old name.txt")
    );
    assert_eq!(by_path["new name.txt"].additions, 1);
    assert_eq!(by_path["staged.txt"].additions, 1);
    assert_eq!(by_path["notes\t2026.txt"].status, 'U');
    assert_eq!(by_path["notes\t2026.txt"].additions, 2);
}

#[tokio::test]
async fn repository_without_a_first_commit_still_reports_changes() {
    let repository = TestRepository::new().await;
    repository.write("package.json", "{\n  \"name\": \"new\"\n}\n");

    let changes = git_status_at(&repository.0).await.unwrap();

    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].path, "package.json");
    assert_eq!(changes[0].status, 'U');
    assert_eq!(changes[0].additions, 3);
}

// --- AI review input capture ---------------------------------------------

/// A repository with one commit on `main` and a task branch on top, which is
/// the shape every workspace review actually runs against.
async fn repository_with_task_branch() -> TestRepository {
    let repository = TestRepository::new().await;
    repository.write("README.md", "# Base\n");
    repository.write("src/keep.rs", "fn keep() {}\n");
    repository.write(".gitignore", "ignored/\n");
    repository.git(&["add", "."]).await;
    repository.git(&["commit", "-qm", "base"]).await;
    repository.git(&["branch", "-M", "main"]).await;
    repository.git(&["checkout", "-qb", "task"]).await;
    repository
}

fn indexes(repository: &TestRepository) -> PathBuf {
    let directory = repository.0.parent().unwrap().join(format!(
        "exec-review-indexes-{}",
        repository.0.file_name().unwrap().to_string_lossy()
    ));
    std::fs::create_dir_all(&directory).unwrap();
    directory
}

/// The one guarantee this whole module exists to provide. If capture read or
/// wrote the person's index, an AI review would silently stage their work.
#[tokio::test]
async fn capture_never_reads_or_writes_the_persons_own_index() {
    let repository = repository_with_task_branch().await;
    let indexes = indexes(&repository);

    // A deliberately unusual index state: one file staged, one modified but
    // not staged. Neither may move.
    repository.write("staged.rs", "staged\n");
    repository.git(&["add", "staged.rs"]).await;
    repository.write("src/keep.rs", "fn keep() { /* edited */ }\n");
    // Read the index bytes with no Git command in between. `git status`
    // itself refreshes the stat cache, so a timestamp would prove nothing
    // about capture; the recorded content is the actual invariant.
    let index_file = repository.0.join(".git/index");
    let before = git(&repository.0, &["status", "--porcelain=v1"])
        .await
        .unwrap();
    let index_before = std::fs::read(&index_file).unwrap();

    let captured = capture_saved_tree(&repository.0, "main", &indexes)
        .await
        .expect("capture");

    assert_eq!(
        index_before,
        std::fs::read(&index_file).unwrap(),
        "capture must not write one byte of the person's index"
    );
    assert!(
        !repository.0.join(".git/index.lock").exists(),
        "capture must never take the lock that would block the person's own Git"
    );
    let after = git(&repository.0, &["status", "--porcelain=v1"])
        .await
        .unwrap();
    assert_eq!(
        before, after,
        "capture must leave staged and unstaged state exactly as the person left it"
    );
    assert!(
        captured.index_path.starts_with(&indexes),
        "the accepted index lives in Exec's managed directory, not in .git"
    );
    assert_ne!(captured.tree_oid, "");
    std::fs::remove_dir_all(&indexes).unwrap();
}

/// Saved means saved to disk, whether or not it was staged, and ignored
/// content is not saved work at all.
#[tokio::test]
async fn capture_includes_every_saved_change_and_excludes_ignored_content() {
    let repository = repository_with_task_branch().await;
    let indexes = indexes(&repository);

    repository.write("src/keep.rs", "fn keep() { /* edited */ }\n");
    repository.write("added.rs", "fn added() {}\n");
    repository.git(&["add", "added.rs"]).await;
    repository.write("untracked.rs", "fn untracked() {}\n");
    repository.write("ignored/secret.rs", "fn ignored() {}\n");
    std::fs::remove_file(repository.0.join("README.md")).unwrap();

    let captured = capture_saved_tree(&repository.0, "main", &indexes)
        .await
        .expect("capture");
    let entries = tree_entries(&repository.0, &captured.tree_oid)
        .await
        .expect("entries");
    let paths: Vec<&str> = entries.iter().map(|entry| entry.path.as_str()).collect();

    assert!(
        paths.contains(&"added.rs"),
        "staged additions are saved work"
    );
    assert!(
        paths.contains(&"untracked.rs"),
        "unstaged, untracked, non-ignored files are saved work"
    );
    assert!(
        !paths.contains(&"README.md"),
        "a deleted file must not survive in the captured tree"
    );
    assert!(
        !paths.iter().any(|path| path.starts_with("ignored/")),
        "ignored content is not reviewed and must never be exported"
    );

    let range = review_range(&repository.0, &captured.merge_base, &captured.tree_oid)
        .await
        .expect("range");
    let changed: Vec<&str> = range
        .changes
        .iter()
        .map(|change| change.path.as_str())
        .collect();
    assert_eq!(
        changed,
        vec!["README.md", "added.rs", "src/keep.rs", "untracked.rs"]
    );
    assert!(!range.touches_submodule);
    std::fs::remove_dir_all(&indexes).unwrap();
}

/// A finding must reopen what the reviewer read, not whatever a person
/// saved after the review began. This is the boundary that protects a
/// current worktree from being presented as historical AI evidence.
#[tokio::test]
async fn review_file_diff_reads_the_captured_tree_not_the_live_worktree() {
    let repository = repository_with_task_branch().await;
    let indexes = indexes(&repository);
    repository.write("src/keep.rs", "fn keep() { /* reviewed */ }\n");
    let captured = capture_saved_tree(&repository.0, "main", &indexes)
        .await
        .expect("capture");

    // This is saved after the review's tree was accepted. It must not be
    // visible in either side of the finding diff.
    repository.write("src/keep.rs", "fn keep() { /* newer */ }\n");
    let diff = review_file_diff(
        &repository.0,
        &captured.merge_base,
        &captured.tree_oid,
        "src/keep.rs",
    )
    .await
    .expect("read captured finding")
    .expect("captured path is changed");

    assert_eq!(diff.change.path, "src/keep.rs");
    assert_eq!(diff.original, "fn keep() {}\n");
    assert_eq!(diff.modified, "fn keep() { /* reviewed */ }\n");
    std::fs::remove_dir_all(&indexes).unwrap();
}

/// Staleness is exactly "the tree ids differ". Anything cheaper would report
/// a review as current after the code it described had already changed.
#[tokio::test]
async fn the_current_tree_matches_a_capture_until_content_actually_changes() {
    let repository = repository_with_task_branch().await;
    let indexes = indexes(&repository);
    repository.write("src/keep.rs", "fn keep() { /* edited */ }\n");

    let captured = capture_saved_tree(&repository.0, "main", &indexes)
        .await
        .expect("capture");
    assert_eq!(
        current_saved_tree(&repository.0, &indexes).await.unwrap(),
        captured.tree_oid,
        "nothing changed, so the review still describes what is saved"
    );

    // Staging alone moves no bytes on disk, so it must not invalidate a review.
    repository.git(&["add", "."]).await;
    assert_eq!(
        current_saved_tree(&repository.0, &indexes).await.unwrap(),
        captured.tree_oid,
        "staging is not a content change"
    );

    repository.write("src/keep.rs", "fn keep() { /* edited again */ }\n");
    assert_ne!(
        current_saved_tree(&repository.0, &indexes).await.unwrap(),
        captured.tree_oid,
        "a real edit makes the stored review describe an earlier version"
    );

    // The staleness check proves its answer the same way the capture does,
    // by staging twice and requiring agreement. A single pass could name a
    // tree that existed only between two writes, and a review would be
    // reported stale - or current - for a state that was never saved.
    let first = current_saved_tree(&repository.0, &indexes).await.unwrap();
    let second = current_saved_tree(&repository.0, &indexes).await.unwrap();
    assert_eq!(
        first, second,
        "a quiet worktree must answer the same way every time"
    );
    // Neither pass leaves an index behind: they are named, so a leak would
    // be a file that still exists here.
    for name in ["current-a", "current-b"] {
        assert!(!indexes.join(name).exists(), "{name} outlived its check");
    }
    std::fs::remove_dir_all(&indexes).unwrap();
}

/// A repository with no merge base against the configured branch has no
/// range to review, and the person is told which branch is the problem.
#[tokio::test]
async fn capture_refuses_when_the_comparison_base_cannot_be_resolved() {
    let repository = repository_with_task_branch().await;
    let indexes = indexes(&repository);

    assert!(matches!(
        capture_saved_tree(&repository.0, "branch-that-does-not-exist", &indexes).await,
        Err(ReviewCaptureError::BaseUnavailable)
    ));

    let unborn = TestRepository::new().await;
    unborn.write("only.rs", "fn only() {}\n");
    assert!(
        matches!(
            capture_saved_tree(&unborn.0, "main", &indexes).await,
            Err(ReviewCaptureError::BaseUnavailable)
        ),
        "a repository with no history has nothing to compare against"
    );
    std::fs::remove_dir_all(&indexes).unwrap();
}

/// The export is the security boundary: a reviewer gets source and nothing
/// that points back at the repository it came from.
#[tokio::test]
async fn the_export_contains_the_captured_content_and_no_repository_pointer() {
    let repository = repository_with_task_branch().await;
    let indexes = indexes(&repository);
    repository.write("src/keep.rs", "fn keep() { /* edited */ }\n");
    repository.write("untracked.rs", "fn untracked() {}\n");
    repository.write("ignored/secret.rs", "leak\n");

    let captured = capture_saved_tree(&repository.0, "main", &indexes)
        .await
        .expect("capture");
    let destination = indexes.join("export");
    export_tree_to_directory(&repository.0, &captured.index_path, &destination)
        .await
        .expect("export");

    assert_eq!(
        std::fs::read_to_string(destination.join("src/keep.rs")).unwrap(),
        "fn keep() { /* edited */ }\n"
    );
    assert!(destination.join("untracked.rs").exists());
    assert!(
        !destination.join("ignored").exists(),
        "ignored content must not reach a provider"
    );

    // No `.git` anywhere: no repository, no worktree file, no pointer.
    let mut stack = vec![destination.clone()];
    while let Some(directory) = stack.pop() {
        for entry in std::fs::read_dir(&directory).unwrap() {
            let entry = entry.unwrap();
            assert_ne!(
                entry.file_name(),
                std::ffi::OsStr::new(".git"),
                "the export must contain no repository-control entry"
            );
            if entry.file_type().unwrap().is_dir() {
                stack.push(entry.path());
            }
        }
    }
    std::fs::remove_dir_all(&indexes).unwrap();
}

/// A pin keeps the reviewed object alive; cleanup removes only its own pin.
#[tokio::test]
async fn a_pin_is_idempotent_for_its_own_object_and_refuses_another() {
    let repository = repository_with_task_branch().await;
    let indexes = indexes(&repository);
    repository.write("src/keep.rs", "fn keep() { /* one */ }\n");
    let first = capture_saved_tree(&repository.0, "main", &indexes)
        .await
        .expect("capture");
    repository.write("src/keep.rs", "fn keep() { /* two */ }\n");
    let second = capture_saved_tree(&repository.0, "main", &indexes)
        .await
        .expect("capture");
    assert_ne!(first.tree_oid, second.tree_oid);

    let ref_name = "refs/exec/reviews/batch_test";
    pin_review_tree(&repository.0, ref_name, &first.tree_oid)
        .await
        .expect("pin");
    pin_review_tree(&repository.0, ref_name, &first.tree_oid)
        .await
        .expect("re-pinning the same object is a retry, not a conflict");
    assert!(
        matches!(
            pin_review_tree(&repository.0, ref_name, &second.tree_oid).await,
            Err(ReviewCaptureError::Unstable)
        ),
        "one batch identity must never name two different trees"
    );

    // Cleanup states the object it believes it owns, so it cannot delete a
    // ref that something else has since moved.
    unpin_review_tree(&repository.0, ref_name, &second.tree_oid).await;
    assert_eq!(
        rev_parse_optional(&repository.0, ref_name.to_string())
            .await
            .unwrap()
            .as_deref(),
        Some(first.tree_oid.as_str()),
        "a mismatched expected object must not delete the pin"
    );
    unpin_review_tree(&repository.0, ref_name, &first.tree_oid).await;
    assert_eq!(
        rev_parse_optional(&repository.0, ref_name.to_string())
            .await
            .unwrap(),
        None
    );
    std::fs::remove_dir_all(&indexes).unwrap();
}

#[test]
fn tree_listings_and_raw_diffs_are_parsed_without_filesystem_io() {
    let entries = parse_tree_entries(
        "100644 blob abc123    42\tsrc/main.rs\x00120000 blob def456     9\tlink\x00160000 commit fff     -\tvendor/sub\x00",
    );
    assert_eq!(entries.len(), 3);
    assert_eq!(entries[0].size, 42);
    assert!(!entries[0].is_symlink());
    assert!(entries[1].is_symlink());
    assert_eq!(entries[2].size, 0, "a submodule reports no byte count");

    // A changed submodule is only visible through the raw format's modes.
    let range = parse_raw_diff(
        ":160000 160000 aaa bbb M\x00vendor/sub\x00",
        &HashMap::new(),
    );
    assert!(range.touches_submodule);

    // A rename carries source then destination; the destination is the
    // identity every other view uses.
    let mut counts = HashMap::new();
    counts.insert("new name.txt".to_string(), (1u64, 0u64));
    let range = parse_raw_diff(
        ":100644 100644 aaa bbb R100\x00old name.txt\x00new name.txt\x00:100644 000000 ccc ddd D\x00gone.rs\x00",
        &counts,
    );
    assert!(!range.touches_submodule);
    assert_eq!(range.changes.len(), 2);
    assert_eq!(range.changes[0].path, "gone.rs");
    assert_eq!(range.changes[0].status, 'D');
    assert_eq!(range.changes[1].path, "new name.txt");
    assert_eq!(range.changes[1].status, 'R');
    assert_eq!(
        range.changes[1].previous_path.as_deref(),
        Some("old name.txt")
    );
    assert_eq!(range.changes[1].additions, 1);
}

#[tokio::test]
async fn plan_propagation_uses_exact_git_blobs_for_all_three_states() {
    let repository = TestRepository::new().await;
    let relative = Path::new(".exec/plans/release/plan.md");
    repository.write("confirmed-plan.md", "# Release\n");
    repository.write(relative.to_str().unwrap(), "# Release\n");

    let observation = observe_plan_git_propagation(
        &repository.0,
        &repository.0.join("confirmed-plan.md"),
        relative,
        "main",
    )
    .await
    .unwrap();
    assert_eq!(observation.state, PlanGitPropagationState::NotCommitted);
    assert!(!observation.committed_here);
    assert!(!observation.shared);

    repository
        .git(&["add", ".exec/plans/release/plan.md"])
        .await;
    repository.git(&["commit", "-qm", "confirm plan"]).await;
    let observation = observe_plan_git_propagation(
        &repository.0,
        &repository.0.join("confirmed-plan.md"),
        relative,
        "main",
    )
    .await
    .unwrap();
    assert_eq!(
        observation.state,
        PlanGitPropagationState::CommittedNotShared
    );
    assert!(observation.committed_here);
    assert!(!observation.shared);

    repository
        .git(&["update-ref", "refs/remotes/origin/main", "HEAD"])
        .await;
    let observation = observe_plan_git_propagation(
        &repository.0,
        &repository.0.join("confirmed-plan.md"),
        relative,
        "main",
    )
    .await
    .unwrap();
    assert_eq!(observation.state, PlanGitPropagationState::Shared);
    assert!(observation.shared);
}
