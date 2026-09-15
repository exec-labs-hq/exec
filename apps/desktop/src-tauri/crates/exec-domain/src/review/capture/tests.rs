#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use crate::git::{self, ReviewCaptureError, TreeEntry};
use crate::paths::{allocate_review_batch_paths, PrivateRoots};

use super::admission::managed_bytes;
use super::cleanup::relax_permissions;
use super::safety::resolve_within;
use super::*;

fn entry(path: &str, mode: &str, size: u64) -> TreeEntry {
    TreeEntry {
        mode: mode.into(),
        size,
        path: path.into(),
    }
}

#[test]
fn a_link_may_point_inside_its_own_export_and_nowhere_else() {
    // Ordinary, useful links inside a project.
    assert!(resolve_within(Path::new("src"), Path::new("./util.rs")).is_some());
    assert!(resolve_within(Path::new("src/deep"), Path::new("../shared.rs")).is_some());
    assert!(resolve_within(Path::new(""), Path::new("a/b/c")).is_some());

    // An absolute target is the credential-read case and is never allowed,
    // however innocuous it looks.
    assert!(resolve_within(Path::new("src"), Path::new("/etc/passwd")).is_none());
    assert!(resolve_within(Path::new("src"), Path::new("/tmp/x")).is_none());

    // Climbing out, whether in one step or by a longer route.
    assert!(resolve_within(Path::new(""), Path::new("../outside")).is_none());
    assert!(resolve_within(Path::new("src"), Path::new("../../outside")).is_none());
    assert!(resolve_within(Path::new("src"), Path::new("../src/../../out")).is_none());

    // Returning to the root exactly is still inside it.
    assert!(resolve_within(Path::new("src"), Path::new("../root.rs")).is_some());
}

#[test]
fn an_export_with_an_escaping_link_is_refused_before_it_is_copied() {
    let root = std::env::temp_dir().join(format!("exec-review-links-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::write(root.join("src/util.rs"), "fn util() {}\n").unwrap();

    let safe = entry("src/link.rs", "120000", 8);
    std::os::unix::fs::symlink("util.rs", root.join("src/link.rs")).unwrap();
    assert!(verify_symlinks(&root, std::slice::from_ref(&safe)).is_ok());

    let escaping = entry("src/escape", "120000", 16);
    std::os::unix::fs::symlink("../../../etc", root.join("src/escape")).unwrap();
    assert_eq!(
        verify_symlinks(&root, &[safe.clone(), escaping]),
        Err(CaptureRefusal::UnsafeSymlink)
    );

    let absolute = entry("src/absolute", "120000", 16);
    std::os::unix::fs::symlink("/etc/hosts", root.join("src/absolute")).unwrap();
    assert_eq!(
        verify_symlinks(&root, &[absolute]),
        Err(CaptureRefusal::UnsafeSymlink)
    );

    // A tree that claims a link where the export has none is a shape this
    // code does not understand, so it refuses rather than guessing.
    assert_eq!(
        verify_symlinks(&root, &[entry("src/missing", "120000", 4)]),
        Err(CaptureRefusal::UnsafeSymlink)
    );

    // A regular file is not inspected at all, however it is named.
    assert!(verify_symlinks(&root, &[entry("src/util.rs", "100644", 13)]).is_ok());
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn input_budgets_are_checked_from_object_sizes_before_anything_is_written() {
    let ordinary = vec![entry("a.rs", "100644", 1024), entry("b.rs", "100644", 2048)];
    assert_eq!(enforce_input_budgets(&ordinary, 2, 1), Ok(3072));
    // Three reviewers materialize three logical copies of the same input.
    assert_eq!(enforce_input_budgets(&ordinary, 2, 3), Ok(9216));

    assert_eq!(
        enforce_input_budgets(&ordinary, budget::CHANGED_PATHS + 1, 1),
        Err(CaptureRefusal::InputTooLarge)
    );
    assert_eq!(
        enforce_input_budgets(&[entry("huge.bin", "100644", budget::FILE_BYTES + 1)], 1, 1),
        Err(CaptureRefusal::InputTooLarge),
        "one oversized file is refused even when the total would fit"
    );

    // A source tree at the per-run ceiling, built from files that each fit.
    let at_ceiling: Vec<TreeEntry> = (0..16)
        .map(|index| entry(&format!("big-{index}.bin"), "100644", 32 * 1024 * 1024))
        .collect();
    assert_eq!(
        enforce_input_budgets(&at_ceiling, 1, 1),
        Ok(budget::SOURCE_BYTES)
    );
    assert_eq!(
        enforce_input_budgets(
            &[at_ceiling.as_slice(), &[entry("one-more.rs", "100644", 1)]].concat(),
            1,
            1
        ),
        Err(CaptureRefusal::InputTooLarge)
    );

    // The batch ceiling is currently implied rather than independent: it is
    // exactly the per-run ceiling times the reviewer cap, so no input that
    // passes the first two checks can fail it. The assertion states that
    // relationship, and the check is retained so that raising either number
    // without revisiting the other cannot silently triple a person's disk
    // use. This is the case that engages it.
    assert_eq!(
        budget::SOURCE_BYTES * super::super::MAX_REVIEWERS as u64,
        budget::BATCH_BYTES,
        "if these diverge, the batch ceiling stops being a restatement and \
         the comment above must be revisited"
    );
    assert_eq!(
        enforce_input_budgets(&at_ceiling, 1, super::super::MAX_REVIEWERS as u64 + 1),
        Err(CaptureRefusal::InputTooLarge)
    );

    // Sizes are summed with saturation, so a malformed listing cannot wrap
    // around into a small number that passes.
    assert_eq!(
        enforce_input_budgets(&[entry("x", "100644", u64::MAX)], 1, 1),
        Err(CaptureRefusal::InputTooLarge)
    );
}

#[test]
fn every_refusal_names_a_code_from_the_closed_review_vocabulary() {
    for refusal in [
        CaptureRefusal::SecretPathsUnconfirmed,
        CaptureRefusal::InputChanged,
        CaptureRefusal::InputTooLarge,
        CaptureRefusal::DiskLimit,
        CaptureRefusal::BaseUnavailable,
        CaptureRefusal::UnsafeSymlink,
        CaptureRefusal::UnsupportedSubmodule,
        CaptureRefusal::Failed,
    ] {
        assert!(refusal.reason_code().starts_with("review_"));
    }
    // An unstable capture and a conflicting batch pin are the same problem
    // to a person: what they asked to review moved.
    assert_eq!(
        CaptureRefusal::from(ReviewCaptureError::Unstable),
        CaptureRefusal::InputChanged
    );
    assert_eq!(
        CaptureRefusal::from(ReviewCaptureError::BaseUnavailable),
        CaptureRefusal::BaseUnavailable
    );
    // A Git message can name a path or quote repository content, so it is
    // flattened rather than forwarded.
    assert_eq!(
        CaptureRefusal::from(ReviewCaptureError::Git(
            crate::reliability::ServiceError::new(
                "whatever",
                "/Users/someone/secret-project",
                true,
            )
        )),
        CaptureRefusal::Failed
    );
}

#[test]
fn an_orphaned_export_is_erased_but_live_work_and_scratch_are_left_alone() {
    let root = std::env::temp_dir().join(format!("exec-review-sweep-{}", uuid::Uuid::new_v4()));
    let roots = PrivateRoots::from_app_data(&root);
    std::fs::create_dir_all(roots.review_cache.join("batch_orphan/runs/run_a/source")).unwrap();
    std::fs::create_dir_all(roots.review_cache.join("batch_live/runs/run_a/source")).unwrap();
    let scratch = scratch_directory(&roots, "epoch-current");
    std::fs::create_dir_all(&scratch).unwrap();
    std::fs::write(scratch.join("index-1"), b"in use").unwrap();
    // Scratch from a process that died mid-check has no reader left.
    let abandoned = scratch_directory(&roots, "epoch-previous");
    std::fs::create_dir_all(&abandoned).unwrap();
    std::fs::write(abandoned.join("index-1"), b"abandoned").unwrap();
    // Read-only inputs must not survive as an undeletable directory.
    let guarded = roots
        .review_cache
        .join("batch_orphan/runs/run_a/review-input.json");
    write_read_only(&guarded, b"{}").unwrap();

    let live: HashSet<String> = ["batch_live".to_string()].into_iter().collect();
    discard_orphaned_exports(&roots, &live, "epoch-current");

    assert!(
        !roots.review_cache.join("batch_orphan").exists(),
        "a copy of someone's source with no reviewer left must not survive a restart"
    );
    assert!(roots.review_cache.join("batch_live").exists());
    assert!(
        scratch.join("index-1").exists(),
        "a temporary index in use must not be swept out from under its reader"
    );
    assert!(
        !abandoned.exists(),
        "a temporary index from a dead process epoch must not accumulate"
    );
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn the_review_ref_is_a_private_namespace_that_is_never_a_branch_or_tag() {
    let name = review_ref_name("batch_7ac90f1");
    assert_eq!(name, "refs/exec/reviews/batch_7ac90f1");
    assert!(!name.starts_with("refs/heads/"));
    assert!(!name.starts_with("refs/tags/"));
    assert!(!name.starts_with("refs/remotes/"));
}

/// A repository on a task branch, built with plain `git` so this suite does
/// not depend on another module's test helpers.
struct Fixture {
    worktree: PathBuf,
    home: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let home = std::env::temp_dir().join(format!("exec-review-e2e-{}", uuid::Uuid::new_v4()));
        let worktree = home.join("source-repository");
        std::fs::create_dir_all(&worktree).unwrap();
        let fixture = Self { worktree, home };
        fixture.git(&["init", "-q"]);
        fixture.git(&["config", "user.email", "review-tests@exec.local"]);
        fixture.git(&["config", "user.name", "Exec Review Tests"]);
        fixture.write(".gitignore", "node_modules/\n");
        fixture.write("src/base.rs", "fn base() {}\n");
        fixture.git(&["add", "."]);
        fixture.git(&["commit", "-qm", "base"]);
        fixture.git(&["branch", "-M", "main"]);
        fixture.git(&["checkout", "-qb", "task"]);
        fixture
    }

    fn git(&self, args: &[&str]) {
        let status = std::process::Command::new("git")
            .arg("-C")
            .arg(&self.worktree)
            .args(args)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(status.success(), "git {args:?}");
    }

    fn write(&self, path: &str, contents: &str) {
        let path = self.worktree.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, contents).unwrap();
    }

    fn roots(&self) -> PrivateRoots {
        PrivateRoots::from_app_data(&self.home)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        relax_permissions(&self.home);
        let _ = std::fs::remove_dir_all(&self.home);
    }
}

/// The whole promise of this module, end to end: every reviewer gets its own
/// complete copy of the captured content, a patch, bounded metadata, and
/// nothing that points back at the repository.
#[tokio::test]
async fn each_reviewer_receives_an_independent_export_with_no_repository_pointer() {
    let fixture = Fixture::new();
    let roots = fixture.roots();
    fixture.write("src/base.rs", "fn base() { /* changed */ }\n");
    fixture.write("src/added.rs", "fn added() {}\n");
    fixture.write("node_modules/dependency.js", "module.exports = 1;\n");

    let runs = vec![
        "run_a".to_string(),
        "run_b".to_string(),
        "run_c".to_string(),
    ];
    // Carried forward so a reviewer can check whether an earlier finding was
    // actually fixed rather than assuming the new code is clean.
    let previous = PreviousReview {
        schema_version: 1,
        reviewed_tree_oid: "0".repeat(40),
        findings: vec![PriorFinding {
            path: Some("src/base.rs".to_string()),
            start_line: Some(1),
            end_line: None,
            severity: "high".to_string(),
            title: "base never validates its input".to_string(),
            body: "Impact: bad input reaches the caller.".to_string(),
        }],
    };
    let prepared = prepare_workspace_review(
        WorkspaceReviewCaptureRequest {
            worktree: &fixture.worktree,
            base_branch: "main",
            roots: &roots,
            batch_id: "batch_e2e",
            run_ids: &runs,
            live_batches: &HashSet::new(),
            previous: Some(&previous),
        },
        |_| Ok(()),
    )
    .await
    .expect("prepare");

    assert_eq!(prepared.changed_file_count, 2);
    assert_eq!(
        prepared.changed_paths,
        ["src/added.rs".to_string(), "src/base.rs".to_string()]
            .into_iter()
            .collect::<HashSet<_>>()
    );

    for run_id in &runs {
        let source = run_source_directory(&prepared.paths, run_id);
        assert_eq!(
            std::fs::read_to_string(source.join("src/base.rs")).unwrap(),
            "fn base() { /* changed */ }\n",
            "{run_id} must receive the captured content"
        );
        assert!(source.join("src/added.rs").exists());
        assert!(
            !source.join("node_modules").exists(),
            "an ignored dependency directory is not source and is never shared"
        );
        assert!(!source.join(".git").exists());

        let run = prepared.paths.run(run_id);
        let patch = std::fs::read_to_string(run.join(PATCH_FILE)).unwrap();
        assert!(patch.contains("src/added.rs"));
        let metadata = std::fs::read_to_string(run.join(METADATA_FILE)).unwrap();
        assert!(metadata.contains(&prepared.tree_oid));

        // Every reviewer sees the same previous review, or their answers
        // about it cannot be compared.
        let carried = std::fs::read_to_string(run.join(PREVIOUS_FINDINGS_FILE))
            .expect("previous findings travel with each export");
        assert!(carried.contains("base never validates its input"));
        assert!(
            std::fs::metadata(run.join(PREVIOUS_FINDINGS_FILE))
                .unwrap()
                .permissions()
                .readonly(),
            "{run_id} could edit the previous review it was given"
        );

        // Nothing handed to a reviewer may name the source repository or
        // the worktree it came from.
        let worktree = fixture.worktree.to_string_lossy().to_string();
        for document in [&patch, &metadata] {
            assert!(
                !document.contains(&worktree),
                "{run_id} was handed an absolute source path"
            );
            assert!(!document.contains("source-repository"));
        }
        assert!(
            std::fs::metadata(run.join(METADATA_FILE))
                .unwrap()
                .permissions()
                .readonly(),
            "review input is meant to be read, not edited"
        );
    }

    // Scratch writes by one reviewer must not reach another's source.
    let scratch = run_source_directory(&prepared.paths, "run_a").join("src/base.rs");
    std::fs::write(&scratch, "fn base() { /* reviewer a scribbled */ }\n").unwrap();
    assert_eq!(
        std::fs::read_to_string(run_source_directory(&prepared.paths, "run_b").join("src/base.rs"))
            .unwrap(),
        "fn base() { /* changed */ }\n",
        "reviewers must not be able to influence each other through shared bytes"
    );

    // The temporary index named every captured path; it does not outlive
    // the capture that needed it.
    assert!(!prepared.paths.indexes.exists());

    // The tree is pinned for the batch's lifetime, so garbage collection
    // cannot remove the object a running review describes.
    assert_eq!(
        git::resolve_ref(&fixture.worktree, &review_ref_name("batch_e2e")).await,
        Ok(Some(prepared.tree_oid.clone())),
    );

    let released = discard_workspace_review(
        Some(&fixture.worktree),
        &roots,
        "batch_e2e",
        Some(&prepared.tree_oid),
    )
    .await;
    assert!(released, "cleanup reports what actually happened");
    assert!(!prepared.paths.root.exists(), "cleanup removes the batch");
    assert_eq!(
        git::resolve_ref(&fixture.worktree, &review_ref_name("batch_e2e")).await,
        Ok(None),
        "a pin left in someone's repository is a ref nothing remembers creating"
    );

    // Erasing a batch that is already gone is success, not a second
    // deletion: recovery calls this on rows whose work finished long ago.
    assert!(
        discard_workspace_review(
            Some(&fixture.worktree),
            &roots,
            "batch_e2e",
            Some(&prepared.tree_oid),
        )
        .await
    );
}

#[tokio::test]
async fn a_tree_is_never_pinned_before_its_cleanup_identity_is_durable() {
    let fixture = Fixture::new();
    let roots = fixture.roots();
    fixture.write("src/base.rs", "fn base() { /* changed */ }\n");

    let refusal = prepare_workspace_review(
        WorkspaceReviewCaptureRequest {
            worktree: &fixture.worktree,
            base_branch: "main",
            roots: &roots,
            batch_id: "batch_no_cleanup_identity",
            run_ids: &["run_a".to_string()],
            live_batches: &HashSet::new(),
            previous: None,
        },
        |_| Err(CaptureRefusal::Failed),
    )
    .await
    .expect_err("a capture must stop before pinning if journaling fails");

    assert_eq!(refusal, CaptureRefusal::Failed);
    assert_eq!(
        git::resolve_ref(
            &fixture.worktree,
            &review_ref_name("batch_no_cleanup_identity")
        )
        .await,
        Ok(None),
        "a ref must not exist without the exact object its cleanup expects"
    );
    assert!(
        discard_workspace_review(
            Some(&fixture.worktree),
            &roots,
            "batch_no_cleanup_identity",
            None,
        )
        .await
    );
}

#[tokio::test]
async fn cleanup_without_its_repository_remains_a_durable_obligation() {
    let fixture = Fixture::new();
    let roots = fixture.roots();
    fixture.write("src/base.rs", "fn base() { /* changed */ }\n");
    let prepared = prepare_workspace_review(
        WorkspaceReviewCaptureRequest {
            worktree: &fixture.worktree,
            base_branch: "main",
            roots: &roots,
            batch_id: "batch_missing_worktree",
            run_ids: &["run_a".to_string()],
            live_batches: &HashSet::new(),
            previous: None,
        },
        |_| Ok(()),
    )
    .await
    .expect("prepare");

    assert!(
        !discard_workspace_review(
            None,
            &roots,
            "batch_missing_worktree",
            Some(&prepared.tree_oid),
        )
        .await,
        "without the worktree cleanup cannot prove the private ref is gone"
    );
    assert_eq!(
        git::resolve_ref(
            &fixture.worktree,
            &review_ref_name("batch_missing_worktree")
        )
        .await,
        Ok(Some(prepared.tree_oid.clone()))
    );
    assert!(
        discard_workspace_review(
            Some(&fixture.worktree),
            &roots,
            "batch_missing_worktree",
            Some(&prepared.tree_oid),
        )
        .await
    );
}

/// A refusal can occur after pinning, so the coordinator's persisted
/// cleanup path must leave the repository exactly as it found it.
#[tokio::test]
async fn a_refused_preparation_leaves_no_pin_and_no_export() {
    let fixture = Fixture::new();
    let roots = fixture.roots();
    fixture.write("src/base.rs", "fn base() { /* changed */ }\n");
    // An absolute link is refused after the export, which is after the pin.
    std::os::unix::fs::symlink("/etc/hosts", fixture.worktree.join("src/escape")).unwrap();
    fixture.git(&["add", "-A"]);

    let refusal = prepare_workspace_review(
        WorkspaceReviewCaptureRequest {
            worktree: &fixture.worktree,
            base_branch: "main",
            roots: &roots,
            batch_id: "batch_refused",
            run_ids: &["run_a".to_string()],
            live_batches: &HashSet::new(),
            previous: None,
        },
        |_| Ok(()),
    )
    .await
    .expect_err("an escaping link must be refused");
    assert_eq!(refusal, CaptureRefusal::UnsafeSymlink);
    assert!(
        discard_workspace_review(Some(&fixture.worktree), &roots, "batch_refused", None,).await,
        "the owner must be able to erase a capture that failed before reporting its tree"
    );

    assert_eq!(
        git::resolve_ref(&fixture.worktree, &review_ref_name("batch_refused")).await,
        Ok(None),
        "a refused batch must not leave a ref behind in the person's repository"
    );
    let paths = allocate_review_batch_paths(&roots, "batch_refused");
    assert!(
        !paths.root.exists(),
        "a half-prepared export is not something anyone may keep"
    );
}

/// A source-only export cannot truthfully provide a submodule's content, so
/// admission refuses instead of handing over an empty directory.
#[tokio::test]
async fn a_changed_submodule_is_refused_before_any_reviewer_starts() {
    let fixture = Fixture::new();
    let roots = fixture.roots();

    // A real nested repository, because a gitlink whose directory is absent
    // is treated as a deletion by `git add -A` and would never reach the
    // captured tree. No network or `git submodule add` is needed.
    let nested = fixture.worktree.join("vendor/sub");
    std::fs::create_dir_all(&nested).unwrap();
    for args in [
        vec!["init", "-q"],
        vec!["config", "user.email", "review-tests@exec.local"],
        vec!["config", "user.name", "Exec Review Tests"],
    ] {
        assert!(std::process::Command::new("git")
            .arg("-C")
            .arg(&nested)
            .args(&args)
            .status()
            .unwrap()
            .success());
    }
    std::fs::write(nested.join("lib.rs"), "fn nested() {}\n").unwrap();
    assert!(std::process::Command::new("git")
        .arg("-C")
        .arg(&nested)
        .args(["add", "."])
        .status()
        .unwrap()
        .success());
    assert!(std::process::Command::new("git")
        .arg("-C")
        .arg(&nested)
        .args(["commit", "-qm", "nested"])
        .status()
        .unwrap()
        .success());
    fixture.git(&["add", "vendor/sub"]);
    fixture.git(&["commit", "-qm", "add submodule"]);

    let refusal = prepare_workspace_review(
        WorkspaceReviewCaptureRequest {
            worktree: &fixture.worktree,
            base_branch: "main",
            roots: &roots,
            batch_id: "batch_submodule",
            run_ids: &["run_a".to_string()],
            live_batches: &HashSet::new(),
            previous: None,
        },
        |_| Ok(()),
    )
    .await
    .expect_err("a changed submodule must be refused");
    assert_eq!(refusal, CaptureRefusal::UnsupportedSubmodule);
    assert_eq!(refusal.reason_code(), "review_unsupported_submodule");

    // Nothing was exported, so there is nothing to clean up and no reviewer
    // was ever handed a partial input.
    let paths = allocate_review_batch_paths(&roots, "batch_submodule");
    assert!(!paths.run("run_a").exists());
}

#[test]
fn reclaiming_space_never_evicts_a_batch_a_reviewer_is_reading() {
    let root = std::env::temp_dir().join(format!("exec-review-disk-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(root.join("batch_live")).unwrap();
    std::fs::write(root.join("batch_live/source.rs"), vec![b'x'; 4096]).unwrap();
    std::fs::create_dir_all(root.join("batch_done")).unwrap();
    std::fs::write(root.join("batch_done/source.rs"), vec![b'x'; 4096]).unwrap();

    let live: HashSet<String> = ["batch_live".to_string()].into_iter().collect();

    // Nothing to reclaim: the root is nowhere near its ceiling.
    assert!(reclaim_space(&root, &live, 1024).is_ok());
    assert!(root.join("batch_done").exists());

    // A request larger than the whole ceiling can never be satisfied, and
    // must not destroy anything while discovering that.
    assert_eq!(
        reclaim_space(&root, &live, budget::ROOT_BYTES + 1),
        Err(CaptureRefusal::DiskLimit)
    );
    assert!(root.join("batch_done").exists());
    assert!(root.join("batch_live").exists());

    // Under pressure the finished batch is evicted and the request fits.
    assert_eq!(
        reclaim_space(&root, &live, budget::ROOT_BYTES - 4096),
        Ok(())
    );
    assert!(
        !root.join("batch_done").exists(),
        "a finished batch is reclaimable"
    );
    assert!(
        root.join("batch_live").exists(),
        "a running reviewer's source must never be pulled out from under it"
    );
    assert_eq!(managed_bytes(&root), 4096);

    // With only the live batch left there is nothing further to reclaim.
    // Admission fails before a reviewer starts rather than evicting the
    // source another reviewer is reading at that moment.
    assert_eq!(
        reclaim_space(&root, &live, budget::ROOT_BYTES),
        Err(CaptureRefusal::DiskLimit)
    );
    assert!(root.join("batch_live").exists());
    std::fs::remove_dir_all(&root).unwrap();
}
