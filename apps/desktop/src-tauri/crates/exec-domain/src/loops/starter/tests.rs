#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use crate::loops::report;
use crate::operation::OperationCancellation;
use crate::store::loops::{ClaimedJob, RunStatus};

use super::git::{git, git_stdout};
use super::locks::WorkspaceFileLock;
use super::provision::{provision_worktree, worktree_is_usable};
use super::report_commit::{commit_report, report_ref};
use super::reuse::refresh_workspace;
use super::Settlement;

/// A repository on disk, because every question in these tests - is this a
/// worktree, whose worktree, on which branch - is one only Git can answer.
struct TestRepository(PathBuf);

impl TestRepository {
    async fn new() -> Self {
        let path = std::env::temp_dir().join(format!("exec-loop-starter-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        let repository = Self(path);
        repository.run(&["init", "-q", "-b", "main"]).await;
        repository
            .run(&["config", "user.email", "loops-tests@exec.local"])
            .await;
        repository
            .run(&["config", "user.name", "Exec Loop Tests"])
            .await;
        std::fs::write(path_of(&repository).join("README.md"), "hello\n").unwrap();
        repository.run(&["add", "README.md"]).await;
        repository.run(&["commit", "-qm", "initial"]).await;
        repository
    }

    async fn run(&self, args: &[&str]) {
        git(
            &self.0,
            args.iter().map(OsString::from).collect(),
            &cancellation(),
        )
        .await
        .map_err(|_| format!("git {args:?} failed"))
        .unwrap();
    }
}

fn path_of(repository: &TestRepository) -> &Path {
    &repository.0
}

impl Drop for TestRepository {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn cancellation() -> OperationCancellation {
    let (sender, cancellation) = OperationCancellation::detached();
    // Held for the life of the process: dropping the sender cancels.
    Box::leak(Box::new(sender));
    cancellation
}

/// A helper process, not a test.
///
/// It does nothing unless the parent asks by environment variable, which is
/// how the test below gets a *second operating-system process* holding a
/// workspace claim. Nothing else can prove what happens when Exec is killed
/// while Git is still running.
#[test]
fn workspace_lock_holder() {
    let Ok(path) = std::env::var("EXEC_TEST_HOLD_WORKSPACE_LOCK") else {
        return;
    };
    let _lock = WorkspaceFileLock::acquire(Path::new(&path))
        .expect("the helper process takes the workspace lock");
    std::thread::sleep(std::time::Duration::from_secs(60));
}

/// Filesystem fencing has to survive Exec ending.
///
/// The lease fences the database and the in-process registry fences this
/// process, and neither can speak for a `git worktree add` that was running
/// when Exec was killed: Git is its own process and the operating system
/// does not stop it because its parent died. A restarted Exec finds an
/// empty registry and a live writer it cannot see.
///
/// The lock the kernel holds is the only thing with the property that
/// matters: it is released when the holder ends, however it ends, and it is
/// held for as long as the holder lives.
#[tokio::test]
async fn a_second_worker_cannot_enter_a_workspace_until_the_first_process_is_dead() {
    let directory = std::env::temp_dir().join(format!("exec-loop-lock-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&directory).unwrap();
    let worktree = directory.join("workspace");

    let mut holder = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "--nocapture",
            "loops::starter::tests::workspace_lock_holder",
        ])
        .env("EXEC_TEST_HOLD_WORKSPACE_LOCK", &worktree)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .expect("the helper process starts");

    // Wait for the other process to actually hold it, rather than assuming
    // it got there first.
    let mut held = false;
    for _ in 0..100 {
        if WorkspaceFileLock::acquire(&worktree).is_none() {
            held = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(held, "the helper process should be holding the workspace");

    // Killed, not asked. This is the case a graceful handover cannot cover.
    holder.kill().unwrap();
    holder.wait().unwrap();

    let mut freed = false;
    for _ in 0..100 {
        if WorkspaceFileLock::acquire(&worktree).is_some() {
            freed = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(
        freed,
        "the kernel releases the claim of a process that no longer exists",
    );
    let _ = std::fs::remove_dir_all(&directory);
}

/// Losing the lease has to stop Git, not just the bookkeeping.
///
/// `git worktree add` runs the repository's `post-checkout` hook, so this
/// test has a real Git process genuinely in the middle of creating a
/// workspace when the claim is taken away. Before the cancellation was
/// wired to the lease, this call kept running to its five-minute ceiling
/// while another worker removed and recreated the same directory.
#[tokio::test]
async fn losing_the_lease_stops_git_in_the_middle_of_creating_a_workspace() {
    let repository = TestRepository::new().await;
    let root = path_of(&repository).to_path_buf();
    let hooks = root.join(".git/hooks");
    std::fs::create_dir_all(&hooks).unwrap();
    let hook = hooks.join("post-checkout");
    let marker = root.join("hook-ran");
    std::fs::write(
        &hook,
        format!("#!/bin/sh\ntouch '{}'\nsleep 120\n", marker.display()),
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    let worktree = root
        .parent()
        .unwrap()
        .join(format!("exec-loop-worktree-{}", uuid::Uuid::new_v4()));
    let (cancel, cancellation) = OperationCancellation::detached();
    let watched = marker.clone();
    tokio::spawn(async move {
        // Cancel once the hook has actually started, so this tests a Git
        // process genuinely mid-checkout rather than a lucky interval.
        for _ in 0..400 {
            if watched.exists() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        // Exactly what the lease guard does when the claim is gone.
        let _ = cancel.send(true);
    });

    let started = std::time::Instant::now();
    let outcome = provision_worktree(&root, &worktree, "loop-run-9", "main", &cancellation).await;
    let elapsed = started.elapsed();

    assert!(
        outcome.is_err(),
        "a cancelled preparation must not report success",
    );
    assert!(
        marker.exists(),
        "the hook never ran, so Git was not actually mid-checkout",
    );
    assert!(
        elapsed < std::time::Duration::from_secs(30),
        "Git kept running for {elapsed:?} after the claim was lost",
    );
    let _ = std::fs::remove_dir_all(&worktree);
}

/// A recorded Thread is a claim, not a workspace.
///
/// The worker used to skip provisioning whenever the row existed. A
/// workspace that had been deleted, emptied, or replaced by an ordinary
/// folder therefore passed straight through to the report writer, which
/// created the directories it needed and settled the Run as ready - over
/// something Git had never heard of.
#[tokio::test]
async fn a_directory_git_does_not_recognize_is_never_taken_for_a_workspace() {
    let repository = TestRepository::new().await;
    let root = path_of(&repository).to_path_buf();
    let worktree = root
        .parent()
        .unwrap()
        .join(format!("exec-loop-worktree-{}", uuid::Uuid::new_v4()));

    provision_worktree(&root, &worktree, "loop-run-1", "main", &cancellation())
        .await
        .expect("the worktree is created");
    assert!(
        worktree_is_usable(&root, &worktree, "loop-run-1", &cancellation()).await,
        "a freshly provisioned worktree is usable",
    );
    assert!(
        !worktree_is_usable(&root, &worktree, "another-branch", &cancellation()).await,
        "a worktree on a different branch is not this Run's workspace",
    );

    // The directory disappears, as an external cleanup or a person can
    // make it disappear, and is replaced by an ordinary folder.
    std::fs::remove_dir_all(&worktree).unwrap();
    std::fs::create_dir_all(worktree.join("src")).unwrap();
    assert!(
        !worktree_is_usable(&root, &worktree, "loop-run-1", &cancellation()).await,
        "an ordinary folder is not a workspace, whatever the database remembers",
    );

    // And a worktree of a different repository at the same path is not
    // this Project's either.
    std::fs::remove_dir_all(&worktree).unwrap();
    let other = TestRepository::new().await;
    provision_worktree(
        path_of(&other),
        &worktree,
        "loop-run-1",
        "main",
        &cancellation(),
    )
    .await
    .expect("the other repository provisions its own worktree");
    assert!(
        !worktree_is_usable(&root, &worktree, "loop-run-1", &cancellation()).await,
        "a worktree belonging to another repository is not this Project's workspace",
    );
    let _ = std::fs::remove_dir_all(&worktree);
}

fn job_for(run_id: &str) -> ClaimedJob {
    use crate::store::loops::{RunRecord, TriggerKind};
    ClaimedJob {
        run: RunRecord {
            id: run_id.to_string(),
            loop_id: "loop-1".into(),
            project_id: "repository-1".into(),
            trigger_kind: TriggerKind::RunNow,
            status: RunStatus::Preparing,
            scheduled_for_ms: None,
            version: 1,
            definition_version: 1,
            name: "Reduce flaky tests".into(),
            max_run_seconds: 3600,
            deadline_at_ms: None,
            started_at_ms: None,
            terminal_at_ms: None,
            reason_code: None,
            created_at_ms: 1_757_000_000_000,
            updated_at_ms: 1_757_000_000_000,
        },
        objective: "Find the flakiest test.".into(),
        report_timestamp_ms: 1_757_000_000_000,
        fence: 1,
        attempt: 1,
        worker_id: "worker-1".into(),
    }
}

/// The report is meant to outlive the directory it was written in, and
/// committing it is what makes that true. Pinning it is what keeps it true
/// after the branch is gone.
///
/// Idempotent, because this runs after a settlement that can fail. On the
/// second attempt there is nothing to commit - the file is already
/// committed, byte for byte - and `git commit` says so with a non-zero
/// exit. Reading that as "no commit" forgot a perfectly good one and left
/// the workspace unreclaimable forever, so the same commit has to come
/// back every time.
#[tokio::test]
async fn committing_a_report_twice_returns_the_same_commit() {
    let repository = TestRepository::new().await;
    let root = path_of(&repository).to_path_buf();
    let worktree = root
        .parent()
        .unwrap()
        .join(format!("exec-loop-worktree-{}", uuid::Uuid::new_v4()));
    provision_worktree(&root, &worktree, "loop-run-2", "main", &cancellation())
        .await
        .expect("the worktree is created");

    let job = job_for("run-2");
    let relative = report::relative_path("loop-1", "run-2");
    report::write(&worktree, &relative, "# Report\n").unwrap();

    let first = commit_report(&worktree, &relative, &job, &cancellation())
        .await
        .expect("the report commits");
    let again = commit_report(&worktree, &relative, &job, &cancellation())
        .await
        .expect("a retry finds the commit it already made");
    assert_eq!(first, again, "a retry must not forget the commit");

    // Committed means readable from the repository itself, which is what
    // lets the workspace be reclaimed later without losing the report.
    let body = report::read_committed(&root, &first, &relative)
        .await
        .expect("the committed report is readable from the repository");
    assert_eq!(body, "# Report\n");

    // And pinned outside `refs/heads`, so it stays readable once the Run's
    // branch is deleted and never shows up in anybody's branch list.
    let pinned = git_stdout(
        &root,
        ["rev-parse", "--verify", "--quiet", &report_ref("run-2")],
        &cancellation(),
    )
    .await
    .expect("the report commit is pinned");
    assert_eq!(pinned.trim(), first);
    let branches = git_stdout(
        &root,
        ["for-each-ref", "--format=%(refname)", "refs/heads"],
        &cancellation(),
    )
    .await
    .unwrap();
    assert!(
        !branches.contains("loop-reports"),
        "a pin must not be a branch",
    );
    let _ = std::fs::remove_dir_all(&worktree);
}

/// The boundary this release exists to hold.
///
/// A Loop Run prepares a workspace and stops. If a later change makes the
/// starter launch a coding agent, a terminal agent, or a harness, it will
/// have to edit this list, and editing this list is a conversation rather
/// than an accident.
/// The point of the whole ownership change, proven on a real repository:
/// the next Run of a Loop gets the same directory back, with the tracked
/// tree returned to the base branch and everything Git ignores still there.
/// That second half is the expensive half - it is `node_modules`.
#[tokio::test]
async fn a_later_run_reuses_the_workspace_and_keeps_what_git_ignores() {
    let repository = TestRepository::new().await;
    let root = path_of(&repository);
    // The cache is only invisible to `git status` because the repository
    // says so, which is the same reason it is missing from a fresh
    // checkout in the first place.
    std::fs::write(root.join(".gitignore"), "node_modules/\n").unwrap();
    repository.run(&["add", ".gitignore"]).await;
    repository
        .run(&["commit", "-qm", "ignore dependencies"])
        .await;
    let worktree = root.parent().unwrap().join(format!(
        "exec-loop-starter-workspace-{}",
        uuid::Uuid::new_v4()
    ));
    repository
        .run(&[
            "worktree",
            "add",
            "-q",
            "-b",
            "loop-1",
            worktree.to_str().unwrap(),
            "main",
        ])
        .await;

    // What a first Run leaves behind: a committed report, and a dependency
    // cache that Git never had an opinion about.
    let relative = report::relative_path("loop-1", "run-1");
    report::write(&worktree, &relative, "# First\n").unwrap();
    let job = job_for("run-1");
    let commit = commit_report(&worktree, &relative, &job, &cancellation())
        .await
        .expect("the report is committed on the workspace branch");
    std::fs::create_dir_all(worktree.join("node_modules/left-pad")).unwrap();
    std::fs::write(worktree.join("node_modules/left-pad/index.js"), "cached").unwrap();

    refresh_workspace(root, &worktree, "loop-1", "main", &cancellation())
        .await
        .expect("a clean workspace is handed to the next Run");

    assert!(
        !worktree.join(&relative).exists(),
        "the tracked tree came back to the base branch",
    );
    assert_eq!(
        std::fs::read_to_string(worktree.join("node_modules/left-pad/index.js")).unwrap(),
        "cached",
        "and the dependency cache survived, which is the entire saving",
    );
    // The previous Run's report is still readable, because it was never the
    // working tree that kept it.
    assert_eq!(
        report::read_committed(root, &commit, &relative)
            .await
            .unwrap(),
        "# First\n",
    );

    let _ = std::fs::remove_dir_all(&worktree);
}

/// A Loop's branch outlives its directory, so the Run after a reclaim finds
/// the branch already there. It may be reset - the only thing on it is a
/// report commit, pinned where a branch cannot lose it - and the report
/// stays readable afterwards, which is the promise reclaiming made.
#[tokio::test]
async fn a_workspace_is_rebuilt_on_a_branch_that_outlived_it() {
    let repository = TestRepository::new().await;
    let root = path_of(&repository);
    let worktree = root.parent().unwrap().join(format!(
        "exec-loop-starter-rebuild-{}",
        uuid::Uuid::new_v4()
    ));
    repository
        .run(&[
            "worktree",
            "add",
            "-q",
            "-b",
            "loop-3",
            worktree.to_str().unwrap(),
            "main",
        ])
        .await;
    let relative = report::relative_path("loop-3", "run-1");
    report::write(&worktree, &relative, "# Reclaimed\n").unwrap();
    let commit = commit_report(&worktree, &relative, &job_for("run-1"), &cancellation())
        .await
        .expect("the report is committed and pinned");

    // What a reclaim leaves: the directory gone, the branch and the pin
    // still there.
    repository
        .run(&["worktree", "remove", worktree.to_str().unwrap()])
        .await;
    assert!(!worktree.exists());

    provision_worktree(root, &worktree, "loop-3", "main", &cancellation())
        .await
        .expect("the next Run rebuilds the workspace on the same branch");
    assert!(worktree.join(".git").exists(), "it is a worktree again");
    assert_eq!(
        report::read_committed(root, &commit, &relative)
            .await
            .unwrap(),
        "# Reclaimed\n",
        "and resetting the branch did not take the report with it",
    );

    let _ = std::fs::remove_dir_all(&worktree);
}

/// Reuse means overwriting, so it is allowed only when there is nothing to
/// lose. Anything a person or an agent left uncommitted stops it, and stops
/// it without touching the file.
#[tokio::test]
async fn a_workspace_holding_unsaved_work_is_never_recycled() {
    let repository = TestRepository::new().await;
    let root = path_of(&repository);
    let worktree = root.parent().unwrap().join(format!(
        "exec-loop-starter-unsaved-{}",
        uuid::Uuid::new_v4()
    ));
    repository
        .run(&[
            "worktree",
            "add",
            "-q",
            "-b",
            "loop-2",
            worktree.to_str().unwrap(),
            "main",
        ])
        .await;
    std::fs::write(worktree.join("README.md"), "half an hour of work\n").unwrap();

    let refused = refresh_workspace(root, &worktree, "loop-2", "main", &cancellation())
        .await
        .expect_err("a workspace with unsaved work is not Exec's to reset");
    assert!(matches!(
        refused,
        Settlement::Blocked("workspace_has_unsaved_work")
    ));
    assert_eq!(
        std::fs::read_to_string(worktree.join("README.md")).unwrap(),
        "half an hour of work\n",
        "and nothing about asking the question changed the file",
    );

    let _ = std::fs::remove_dir_all(&worktree);
}

#[test]
fn the_starter_launches_git_and_nothing_else() {
    let source = concat!(include_str!("git.rs"), include_str!("caches.rs"));
    // Split so this test's own text is not one of the matches it counts.
    let needle = concat!("ProcessSpec", "::new(");
    let launches: Vec<&str> = source
        .match_indices(needle)
        .map(|(index, _)| {
            let rest = &source[index + needle.len()..];
            rest.split(',').next().unwrap_or("").trim()
        })
        .collect();
    // `cp` is here for one purpose: asking the filesystem to share blocks
    // with a directory that already exists. It reads and writes nothing
    // else and takes no instruction from a Loop's objective.
    for launched in &launches {
        assert!(
            matches!(*launched, "\"git\"" | "\"cp\""),
            "the starter may only start git and cp; {launched} is a harness by another name",
        );
    }
    // Split for the same reason as the needle above.
    for forbidden in [
        concat!("Harness", "HostRuntime"),
        concat!("harness", "_host"),
        concat!("agent", "_sessions"),
        concat!("pty", "::"),
        concat!("terminal", "_agents"),
    ] {
        assert!(
            !source.contains(forbidden),
            "the starter must not depend on {forbidden}",
        );
    }
}
