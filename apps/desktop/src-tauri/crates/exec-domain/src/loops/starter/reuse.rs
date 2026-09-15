use std::path::Path;

use crate::loops::report;
use crate::operation::OperationCancellation;

use super::git::{git, git_stdout, GitFailure};
use super::report_commit::PIN_NAMESPACE;
use super::settlement::Settlement;

/// Hand a Loop's existing workspace to the next Run of that Loop.
///
/// This is the whole reason a workspace belongs to a Loop rather than to a Run.
/// A checkout is cheap; what a checkout does not contain is not. `node_modules`,
/// `target`, and `.venv` are ignored by Git, so a fresh worktree has none of
/// them and whatever works there rebuilds them from nothing - every Run,
/// forever. Reusing the directory keeps them, and keeps the disk at one
/// checkout per Loop instead of one per Run.
///
/// Reuse means overwriting the previous Run's tracked files, so it is allowed
/// only when there is demonstrably nothing to lose. Two questions, both asked
/// of Git rather than assumed:
///
/// - Is anything uncommitted here? Modified, staged, or untracked all count.
///   Only Exec's own report area is excused, because that is Exec's to
///   overwrite and a report that failed to commit is left exactly where it is.
/// - Does the branch hold anything but report commits? If a coding agent
///   committed work here, resetting would make those commits unreachable.
///
/// Either answer sends the Run to a person instead. Ignored files are
/// deliberately not consulted: they are the caches this exists to preserve.
pub async fn refresh_workspace(
    repository: &Path,
    worktree: &Path,
    branch: &str,
    base_branch: &str,
    cancellation: &OperationCancellation,
) -> Result<(), Settlement> {
    let Ok(status) = git_stdout(worktree, ["status", "--porcelain"], cancellation).await else {
        return Err(Settlement::Requeue("workspace_status_failed"));
    };
    if status.lines().any(|line| !is_exec_report_entry(line)) {
        return Err(Settlement::Blocked("workspace_has_unsaved_work"));
    }
    match inspect_branch(repository, branch, base_branch, cancellation).await {
        BranchState::Absent | BranchState::OnlyReports => {}
        BranchState::HoldsWork => return Err(Settlement::Blocked("workspace_has_unsaved_work")),
        BranchState::Unknown => return Err(Settlement::Requeue("workspace_status_failed")),
    }
    // Back to the Project's base branch, which is where every Run starts. The
    // ignored caches are untouched by this: `reset` speaks only about tracked
    // content, which is precisely the asymmetry that makes reuse worth doing.
    match git(
        worktree,
        vec!["reset".into(), "--hard".into(), base_branch.into()],
        cancellation,
    )
    .await
    {
        Ok(()) => Ok(()),
        Err(GitFailure::Missing) => Err(Settlement::Blocked("project_unavailable")),
        Err(GitFailure::Denied) => Err(Settlement::Blocked("filesystem_permission_required")),
        Err(GitFailure::Other) => Err(Settlement::Requeue("workspace_reset_failed")),
    }
}

/// Is this `git status --porcelain` line about a file Exec itself wrote?
///
/// Conservative by construction: anything this cannot confidently attribute to
/// Exec's report area is treated as the person's, and the person's work is
/// never overwritten. A path this misreads costs a Run that waits for a look,
/// not a file.
fn is_exec_report_entry(line: &str) -> bool {
    if line.len() < 4 {
        return false;
    }
    let mut paths = line[3..].split(" -> ");
    // A rename names two paths and both have to be Exec's.
    paths.all(|path| {
        path.trim()
            .trim_start_matches('"')
            .starts_with(report::EXEC_REPORT_PREFIX)
    })
}

/// What a Loop's branch is carrying, which decides whether Exec may move it.
///
/// Resetting a branch makes every commit it moves off unreachable. Report
/// commits survive that because they are pinned outside `refs/heads`; anything
/// else a Run committed here would not, so its presence means this branch is
/// not Exec's to move and the Run belongs with a person instead.
#[derive(Debug, PartialEq, Eq)]
pub enum BranchState {
    /// No such branch. Nothing to lose.
    Absent,
    /// Only commits Exec made and pinned. Safe to reset.
    OnlyReports,
    /// Commits nothing else references. Never reset.
    HoldsWork,
    /// Git could not say. Not an answer, and not a licence to guess.
    Unknown,
}

pub async fn inspect_branch(
    repository: &Path,
    branch: &str,
    base_branch: &str,
    cancellation: &OperationCancellation,
) -> BranchState {
    // A bound, not a policy: a healthy workspace branch is one report commit
    // ahead of the base branch, so a long list is already the answer.
    const INSPECTED: usize = 16;
    let reference = format!("refs/heads/{branch}");
    if git_stdout(
        repository,
        ["rev-parse", "--verify", "--quiet", &reference],
        cancellation,
    )
    .await
    .map(|tip| tip.trim().is_empty())
    .unwrap_or(true)
    {
        return BranchState::Absent;
    }
    let Ok(ahead) = git_stdout(
        repository,
        [
            "rev-list",
            &format!("--max-count={}", INSPECTED + 1),
            &format!("{base_branch}..{reference}"),
        ],
        cancellation,
    )
    .await
    else {
        return BranchState::Unknown;
    };
    let commits: Vec<&str> = ahead
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    if commits.is_empty() {
        return BranchState::OnlyReports;
    }
    if commits.len() > INSPECTED {
        return BranchState::HoldsWork;
    }
    let Ok(pinned) = git_stdout(
        repository,
        ["for-each-ref", "--format=%(objectname)", PIN_NAMESPACE],
        cancellation,
    )
    .await
    else {
        return BranchState::Unknown;
    };
    let pinned: Vec<&str> = pinned.lines().map(str::trim).collect();
    if commits.iter().all(|commit| pinned.contains(commit)) {
        BranchState::OnlyReports
    } else {
        BranchState::HoldsWork
    }
}
