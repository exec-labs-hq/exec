use super::pins::prune_pins;
use super::workspace::{git, reclaim, Reclaimed};
use crate::loops::starter::{report_ref, PIN_NAMESPACE};
use crate::store::loops::ReclaimableWorkspace;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;

async fn run_git(directory: &Path, args: &[&str]) -> String {
    git(directory, args.iter().map(OsString::from).collect())
        .await
        .map_err(|()| format!("git {args:?} failed"))
        .unwrap()
}

struct Fixture {
    repository: PathBuf,
    worktree: PathBuf,
    report: String,
    commit: String,
}

impl Fixture {
    /// A repository with a Run workspace whose report is committed on the
    /// Run's branch and pinned where the branch is not, which is the state
    /// every reclaim decision is made against.
    async fn new() -> Self {
        let repository =
            std::env::temp_dir().join(format!("exec-loop-reaper-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&repository).unwrap();
        run_git(&repository, &["init", "-q", "-b", "main"]).await;
        run_git(&repository, &["config", "user.email", "reaper@exec.local"]).await;
        run_git(&repository, &["config", "user.name", "Exec Reaper Tests"]).await;
        std::fs::write(repository.join("README.md"), "hello\n").unwrap();
        std::fs::write(repository.join(".gitignore"), "artifacts/\n").unwrap();
        run_git(&repository, &["add", "README.md", ".gitignore"]).await;
        run_git(&repository, &["commit", "-qm", "initial"]).await;
        let worktree = repository.parent().unwrap().join(format!(
            "exec-loop-reaper-worktree-{}",
            uuid::Uuid::new_v4()
        ));
        run_git(
            &repository,
            &[
                "worktree",
                "add",
                "-b",
                "loop-run-1",
                worktree.to_str().unwrap(),
                "main",
            ],
        )
        .await;

        let report = crate::loops::report::relative_path("loop-1", "run-1");
        crate::loops::report::write(&worktree, &report, "# Report\n").unwrap();
        run_git(&worktree, &["add", "--", &report]).await;
        run_git(&worktree, &["commit", "-qm", "report"]).await;
        let commit = run_git(&worktree, &["rev-parse", "HEAD"])
            .await
            .trim()
            .into();

        Self {
            repository,
            worktree,
            report,
            commit,
        }
    }

    async fn pin(&self) {
        run_git(
            &self.repository,
            &["update-ref", &report_ref("run-1"), &self.commit],
        )
        .await;
    }

    fn candidate(&self, commit: Option<&str>) -> ReclaimableWorkspace {
        ReclaimableWorkspace {
            loop_id: "loop-1".into(),
            run_id: "run-1".into(),
            thread_id: "loop-run-1".into(),
            worktree_path: self.worktree.to_string_lossy().into_owned(),
            repository_path: self.repository.to_string_lossy().into_owned(),
            branch_name: "loop-run-1".into(),
            report_commit_sha: commit.map(str::to_string),
        }
    }

    async fn branches(&self) -> String {
        run_git(
            &self.repository,
            &["for-each-ref", "--format=%(refname:short)", "refs/heads"],
        )
        .await
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.worktree);
        let _ = std::fs::remove_dir_all(&self.repository);
    }
}

/// The whole point: the disk comes back, the report does not go with it,
/// and the person's branch list does not grow by one every night.
#[tokio::test]
async fn a_clean_workspace_with_a_pinned_report_is_reclaimed_and_the_report_survives() {
    let fixture = Fixture::new().await;
    fixture.pin().await;

    assert!(matches!(
        reclaim(&fixture.candidate(Some(&fixture.commit))).await,
        Reclaimed::Removed,
    ));
    assert!(!fixture.worktree.exists(), "the disk came back");
    assert!(
        !fixture.branches().await.contains("loop-run-1"),
        "the Run's branch does not outlive its workspace",
    );
    let body =
        crate::loops::report::read_committed(&fixture.repository, &fixture.commit, &fixture.report)
            .await
            .expect("the report is still readable from the repository");
    assert_eq!(body, "# Report\n");
}

/// Somebody's unfinished work outranks the disk it occupies, and no
/// retention rule may overrule that.
#[tokio::test]
async fn a_workspace_with_uncommitted_work_is_kept() {
    let fixture = Fixture::new().await;
    fixture.pin().await;
    std::fs::write(fixture.worktree.join("notes.md"), "half a thought\n").unwrap();
    assert!(matches!(
        reclaim(&fixture.candidate(Some(&fixture.commit))).await,
        Reclaimed::Keep,
    ));
    assert!(fixture.worktree.join("notes.md").exists());
}

/// `git status --porcelain` says nothing about ignored files, so a
/// workspace holding a rendered artifact, a build directory, or a `.env`
/// looked pristine and was deleted with everything in it.
#[tokio::test]
async fn a_workspace_holding_only_ignored_output_is_kept() {
    let fixture = Fixture::new().await;
    fixture.pin().await;
    std::fs::create_dir_all(fixture.worktree.join("artifacts")).unwrap();
    std::fs::write(fixture.worktree.join("artifacts/render.mp4"), "frames").unwrap();
    // Plain status agrees the workspace is clean, which is exactly the trap.
    assert_eq!(
        run_git(&fixture.worktree, &["status", "--porcelain"])
            .await
            .trim(),
        "",
    );
    assert!(matches!(
        reclaim(&fixture.candidate(Some(&fixture.commit))).await,
        Reclaimed::Keep,
    ));
    assert!(fixture.worktree.join("artifacts/render.mp4").exists());
}

/// Until the report is committed, this directory holds the only copy of
/// it, and reclaiming it would delete the one artifact a person is meant
/// to be able to read afterwards.
#[tokio::test]
async fn a_workspace_whose_report_was_never_committed_is_kept() {
    let fixture = Fixture::new().await;
    assert!(matches!(
        reclaim(&fixture.candidate(None)).await,
        Reclaimed::Keep,
    ));
    assert!(fixture.worktree.exists());
}

/// A recorded commit is a claim; the pin is the proof. Without the pin the
/// report is only reachable from a branch this pass is about to consider
/// deleting, so the workspace stays until the pin exists.
#[tokio::test]
async fn a_report_commit_that_was_never_pinned_keeps_its_workspace() {
    let fixture = Fixture::new().await;
    assert!(matches!(
        reclaim(&fixture.candidate(Some(&fixture.commit))).await,
        Reclaimed::Keep,
    ));
    assert!(fixture.worktree.exists());
}

/// A branch that carries more than the report carries work nothing else
/// references. The directory can still go; the branch cannot.
#[tokio::test]
async fn a_branch_with_work_beyond_the_report_is_never_deleted() {
    let fixture = Fixture::new().await;
    fixture.pin().await;
    std::fs::write(fixture.worktree.join("feature.rs"), "fn main() {}\n").unwrap();
    run_git(&fixture.worktree, &["add", "feature.rs"]).await;
    run_git(&fixture.worktree, &["commit", "-qm", "real work"]).await;

    assert!(matches!(
        reclaim(&fixture.candidate(Some(&fixture.commit))).await,
        Reclaimed::Removed,
    ));
    assert!(!fixture.worktree.exists(), "the disk still comes back");
    assert!(
        fixture.branches().await.contains("loop-run-1"),
        "the branch keeps the commit nothing else references",
    );
}

/// A pin keeps a report commit reachable, so the set of pins must be
/// bounded by something. The bound is an invariant: a pin never outlives
/// the Run row that points at it. The direction is the whole safety
/// argument, so it is tested in both directions.
#[tokio::test]
async fn a_pin_outlives_its_run_row_by_nothing() {
    use crate::store::loops::{LoopType, NewLoop};

    let fixture = Fixture::new().await;
    let store = Arc::new(crate::store::tests::store_with_conversation());
    let created = store
        .create_loop(
            "user-1",
            &NewLoop {
                id: "loop-1".into(),
                organization_id: "org-1".into(),
                project_id: "repository-1".into(),
                name: "Reduce flaky tests".into(),
                objective: "Find the flakiest test.".into(),
                loop_type: LoopType::Goal,
                schedule: None,
                max_run_seconds: 3600,
                next_due_at_ms: None,
            },
            1_757_000_000_000,
        )
        .unwrap();
    let live_run = store
        .list_loop_runs("user-1", &created.id, 1, None)
        .unwrap()
        .into_iter()
        .next()
        .expect("creating a Goal Loop admits a Run")
        .id;

    run_git(
        &fixture.repository,
        &["update-ref", &report_ref(&live_run), &fixture.commit],
    )
    .await;
    run_git(
        &fixture.repository,
        &[
            "update-ref",
            &report_ref("run-that-no-row-mentions"),
            &fixture.commit,
        ],
    )
    .await;

    prune_pins(&store, "user-1", &fixture.repository.to_string_lossy()).await;

    let remaining = run_git(
        &fixture.repository,
        &["for-each-ref", "--format=%(refname)", PIN_NAMESPACE],
    )
    .await;
    assert!(
        remaining.contains(&report_ref(&live_run)),
        "a report a person can still open keeps its pin",
    );
    assert!(
        !remaining.contains("run-that-no-row-mentions"),
        "a pin nothing points at does not accumulate forever",
    );
}

/// The reaper deletes directories. It may do that with Git, which knows
/// what a worktree is, and with nothing else - no shell, no `rm -rf`.
#[test]
fn the_reaper_starts_git_and_nothing_else() {
    let source = include_str!("workspace.rs");
    let body = source
        .split_once("#[cfg(test)]")
        .map(|(body, _)| body)
        .unwrap_or(source);
    assert!(body.contains("ProcessSpec::new(\"git\""));
    assert_eq!(
        body.matches("ProcessSpec::new(").count(),
        1,
        "one program, one place",
    );
    for forbidden in ["remove_dir_all", "rm", "sh -c"] {
        assert!(
            !body.contains(&format!("\"{forbidden}\"")),
            "the reaper must not reach for {forbidden}",
        );
    }
}
