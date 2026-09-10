//! Giving Run workspaces back.
//!
//! A workspace is a full checkout of a repository. One belongs to each Loop, so
//! their number is bounded by how many Loops exist rather than by how long they
//! have been running - but a Loop that has stopped being used still holds a
//! checkout, and a deleted one holds it for nothing. Without a stated end they
//! accumulate until a disk fills up, quietly, because the sidebar only ever
//! showed the most recent few per Project. Hiding them was never the same as
//! reclaiming them.
//!
//! The policy is deliberately small and stated in one place:
//!
//! - A workspace whose Loop was deleted is reclaimed as soon as it is safe to:
//!   nothing will ever use it again.
//! - A workspace is reclaimed once its last Run has stopped changing by itself and
//!   it is older than [`RETENTION_MS`], or once its Project already keeps
//!   [`KEEP_PER_PROJECT`] newer ones. A `blocked` Run is included on age only:
//!   it is waiting for a person and its workspace is the evidence they will
//!   want, so it is never evicted merely because newer Runs exist.
//! - A workspace with **anything uncommitted** is never reclaimed. Not modified
//!   files, not untracked files, and not ignored files either - see below. If
//!   somebody or something left content in it, that content outranks the disk
//!   it occupies.
//! - The report must already be **committed and pinned**. Until then the
//!   workspace holds the only copy, and reclaiming it would delete the one
//!   artifact a person is meant to be able to read afterwards.
//! - A **reservation with no directory behind it** is not retention at all: it
//!   is a record that was never true, written before Git ran and left behind by
//!   a preparation that failed in between. It is forgotten as soon as the path
//!   is confirmed absent.
//!
//! ## Ignored files
//!
//! `git status --porcelain` says nothing about ignored files, so a workspace
//! can look pristine while holding a `.env`, a build directory, or a rendered
//! video. This asks with `--ignored=matching` and keeps the workspace if
//! anything at all is there. The asymmetry is deliberate: over-retention costs
//! disk, which a person can see and act on, and over-deletion costs work that
//! cannot be recovered. A garbage collector that guesses is a garbage collector
//! that eventually deletes the wrong thing.
//!
//! ## Branches
//!
//! A branch per Run would accumulate in the person's branch list forever. The
//! report commit is pinned on `refs/exec/loop-reports/<run>` when it is made,
//! so the branch is not what keeps the report alive, and reclaiming a workspace
//! deletes the Run's branch - but only when the branch points at exactly the
//! pinned commit. If anything else was committed on it, the branch stays and
//! nothing is lost.
//!
//! The pins are bounded by an invariant rather than by a count: a pin never
//! outlives the Run row that points at it. After a reclaim, pins in that
//! repository whose Run no longer exists are removed, so the refs Exec leaves
//! behind can never exceed the Runs it recorded. Removing a pin whose row still
//! exists would destroy a report, so the question is always asked of the rows.
//!
//! Everything here is bounded per pass, runs off the UI thread, and never holds
//! a transaction across a Git command or a filesystem call.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::{AppHandle, Emitter};

use crate::operation::policy;
use crate::operation::process::{self, ProcessSpec};
use crate::store::loops::ReclaimableWorkspace;
use crate::store::Store;

use super::starter::{report_ref, PIN_NAMESPACE};
use super::PassOutcome;

/// How long a Run's workspace is kept before it is reclaimed.
///
/// Two weeks is long enough to come back from a holiday and still find the
/// workspace of the Run that failed the night you left, and short enough that a
/// nightly Loop settles at a bounded number of checkouts rather than a growing
/// one.
const RETENTION_MS: i64 = 14 * 24 * 60 * 60 * 1000;

/// Workspaces one Project keeps regardless of age.
///
/// Above the three the sidebar shows, because being able to open the last few
/// Runs is worth more than the disk they take, and low enough that a Loop
/// running every hour cannot leave a hundred checkouts behind.
const KEEP_PER_PROJECT: i64 = 10;

/// How long a reservation with no directory behind it is left alone before it
/// is forgotten. Long enough that a workspace being created right now - the row
/// is written first, by design - is never mistaken for a failed one.
const UNBACKED_GRACE_MS: i64 = 5 * 60 * 1000;

/// Workspaces reclaimed per pass.
///
/// Removal is filesystem work, and a backlog of a hundred must not become one
/// long stall. The next pass continues; nothing here is lost by stopping early.
const RECLAIMED_PER_PASS: usize = 3;

/// One pass of the reaper.
pub(crate) async fn pass(app: &AppHandle, store: &Arc<Store>, user_id: &str) -> PassOutcome {
    let now_ms = chrono::Utc::now().timestamp_millis();

    // Records that were never true first. They cost nothing to settle and they
    // are what a failed preparation leaves behind.
    let list_store = store.clone();
    let list_user = user_id.to_string();
    let Ok(Ok(unbacked)) = tauri::async_runtime::spawn_blocking(move || {
        list_store.unbacked_loop_reservations(&list_user, now_ms - UNBACKED_GRACE_MS)
    })
    .await
    else {
        return Err("reclaim_query_failed");
    };

    let list_store = store.clone();
    let list_user = user_id.to_string();
    let Ok(Ok(candidates)) = tauri::async_runtime::spawn_blocking(move || {
        list_store.reclaimable_loop_workspaces(&list_user, RETENTION_MS, KEEP_PER_PROJECT, now_ms)
    })
    .await
    else {
        return Err("reclaim_query_failed");
    };

    let mut failed = false;
    let mut reclaimed_any = false;

    for candidate in unbacked {
        // Confirmed absent, from the filesystem, not from the status of the
        // Run: a reservation is also what a real workspace looks like for the
        // moment between the row and the directory.
        if Path::new(&candidate.worktree_path).exists() {
            continue;
        }
        match forget(store, user_id, &candidate.loop_id).await {
            true => reclaimed_any = true,
            false => failed = true,
        }
    }

    for candidate in candidates.into_iter().take(RECLAIMED_PER_PASS) {
        match reclaim(&candidate).await {
            Reclaimed::Removed => {
                prune_pins(store, user_id, &candidate.repository_path).await;
                if forget(store, user_id, &candidate.loop_id).await {
                    reclaimed_any = true;
                } else {
                    // The directory is gone but the record still points at it.
                    // The next pass finds the same row, and removing an absent
                    // worktree succeeds, so this converges.
                    failed = true;
                }
            }
            // Somebody's unfinished work, or a report that is still only a
            // file. Both mean: not ours to reclaim, quietly, every pass.
            Reclaimed::Keep => {}
            Reclaimed::Failed => failed = true,
        }
    }
    if reclaimed_any {
        // The Project tree is showing a workspace that no longer exists until
        // it refetches.
        let _ = app.emit("exec://loops-changed", ());
    }
    if failed {
        return Err("reclaim_failed");
    }
    Ok(())
}

/// Remove report pins whose Run no longer exists.
///
/// The direction matters: a ref with no row behind it references a commit
/// nothing can ever ask for again, while a row with no ref is a report a person
/// can no longer read. So the rows are the authority, this only ever deletes
/// refs they do not claim, and it stays quiet about everything else.
async fn prune_pins(store: &Arc<Store>, user_id: &str, repository_path: &str) {
    const PINS_PER_PASS: usize = 50;
    let repository = PathBuf::from(repository_path);
    let Ok(listing) = git(
        &repository,
        vec![
            "for-each-ref".into(),
            "--format=%(refname)".into(),
            PIN_NAMESPACE.into(),
        ],
    )
    .await
    else {
        return;
    };
    let refs: Vec<String> = listing
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .take(PINS_PER_PASS)
        .map(str::to_string)
        .collect();
    if refs.is_empty() {
        return;
    }
    let run_ids: Vec<String> = refs
        .iter()
        .filter_map(|name| name.rsplit('/').next().map(str::to_string))
        .collect();
    let lookup_store = store.clone();
    let lookup_user = user_id.to_string();
    let lookup_ids = run_ids.clone();
    let Ok(Ok(existing)) = tauri::async_runtime::spawn_blocking(move || {
        lookup_store.existing_loop_runs(&lookup_user, &lookup_ids)
    })
    .await
    else {
        // Unknown is not the same as absent. Keeping the pin is the answer
        // that cannot lose a report.
        return;
    };
    for (name, run_id) in refs.iter().zip(run_ids) {
        if existing.contains(&run_id) {
            continue;
        }
        let _ = git(
            &repository,
            vec!["update-ref".into(), "-d".into(), name.clone().into()],
        )
        .await;
    }
}

async fn forget(store: &Arc<Store>, user_id: &str, loop_id: &str) -> bool {
    let store = store.clone();
    let user_id = user_id.to_string();
    let loop_id = loop_id.to_string();
    matches!(
        tauri::async_runtime::spawn_blocking(move || {
            store.forget_loop_workspace(&user_id, &loop_id, chrono::Utc::now().timestamp_millis())
        })
        .await,
        Ok(Ok(()))
    )
}

enum Reclaimed {
    Removed,
    Keep,
    Failed,
}

async fn reclaim(candidate: &ReclaimableWorkspace) -> Reclaimed {
    let worktree = PathBuf::from(&candidate.worktree_path);
    let repository = PathBuf::from(&candidate.repository_path);

    // A report that was never committed exists only inside this directory.
    let Some(report_commit) = candidate.report_commit_sha.as_deref() else {
        return Reclaimed::Keep;
    };
    if !worktree.exists() {
        // Already gone from disk. Let the record catch up with the truth.
        return Reclaimed::Removed;
    }
    // `--ignored=matching` is the whole difference between a workspace that is
    // pristine and one that merely looks pristine. Build output, a rendered
    // artifact, and a `.env` are all invisible without it.
    match git(
        &worktree,
        vec![
            "status".into(),
            "--porcelain".into(),
            "--ignored=matching".into(),
        ],
    )
    .await
    {
        Ok(output) if output.trim().is_empty() => {}
        // Modified, staged, untracked, or ignored content. Somebody's work
        // outranks the disk it occupies, and no retention rule may overrule
        // that.
        Ok(_) => return Reclaimed::Keep,
        Err(_) => return Reclaimed::Failed,
    }
    // The report has to be readable from the repository before the directory
    // that produced it is removed. The pin is what guarantees that, so it is
    // verified rather than assumed - a ref that is missing means the pin never
    // landed, and this workspace is not reclaimable yet.
    match git(
        &repository,
        vec![
            "rev-parse".into(),
            "--verify".into(),
            "--quiet".into(),
            format!("{}^{{commit}}", report_ref(&candidate.run_id)).into(),
        ],
    )
    .await
    {
        Ok(pinned) if pinned.trim() == report_commit => {}
        Ok(_) | Err(_) => return Reclaimed::Keep,
    }
    // Without `--force`, so Git applies the same judgement a second time.
    if git(
        &repository,
        vec![
            "worktree".into(),
            "remove".into(),
            worktree.as_os_str().to_owned(),
        ],
    )
    .await
    .is_err()
    {
        return Reclaimed::Failed;
    }
    prune_branch(&repository, candidate, report_commit).await;
    Reclaimed::Removed
}

/// Delete the Run's branch, but only when it points at exactly the pinned
/// report commit.
///
/// If anything else was ever committed on the branch, its tip is not the report
/// commit, and deleting it would throw away work nothing else references. The
/// branch stays in that case: an extra ref is a much smaller problem than a
/// lost commit. Best effort either way - the worktree is already gone, which is
/// the part that was holding the disk.
async fn prune_branch(
    repository: &Path,
    candidate: &ReclaimableWorkspace,
    report_commit: &str,
) -> bool {
    if candidate.branch_name.is_empty() {
        return false;
    }
    let tip = git(
        repository,
        vec![
            "rev-parse".into(),
            "--verify".into(),
            "--quiet".into(),
            format!("refs/heads/{}^{{commit}}", candidate.branch_name).into(),
        ],
    )
    .await;
    match tip {
        Ok(tip) if tip.trim() == report_commit => git(
            repository,
            vec![
                "branch".into(),
                "--delete".into(),
                "--force".into(),
                candidate.branch_name.clone().into(),
            ],
        )
        .await
        .is_ok(),
        _ => false,
    }
}

async fn git(directory: &Path, args: Vec<OsString>) -> Result<String, ()> {
    if !directory.exists() {
        return Err(());
    }
    let mut all = vec![OsString::from("-C"), directory.as_os_str().to_owned()];
    all.extend(args);
    let output = process::run(
        ProcessSpec::new("git", policy::WORKTREE)
            .args(all)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GCM_INTERACTIVE", "Never")
            .env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes"),
        None,
    )
    .await
    .map_err(|_| ())?;
    if output.exit_code == Some(0) {
        Ok(output.stdout)
    } else {
        Err(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
        let body = crate::loops::report::read_committed(
            &fixture.repository,
            &fixture.commit,
            &fixture.report,
        )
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
        let source = include_str!("reaper.rs");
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
}
