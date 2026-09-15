use std::path::{Path, PathBuf};

use crate::operation::OperationCancellation;

use super::git::{git, git_stdout, GitFailure};
use super::reuse::{inspect_branch, BranchState};
use super::settlement::Settlement;

/// Create the Loop's worktree, repairing a previous interrupted attempt.
///
/// Recovery is expressed in Git's own terms against a path derived from the
/// Loop, which is deterministic and testable.
///
/// Nothing here uses force. A workspace now outlives the Run that created it,
/// so a directory in the way is at least as likely to be a workspace somebody
/// has been working in as it is debris from a crash - and `git worktree remove`
/// already knows the difference. When Git refuses, the answer is a person, not
/// a bigger hammer.
pub async fn provision_worktree(
    repository: &Path,
    worktree: &Path,
    branch: &str,
    base_branch: &str,
    cancellation: &OperationCancellation,
) -> Result<(), Settlement> {
    if let Some(parent) = worktree.parent() {
        if tokio::fs::create_dir_all(parent).await.is_err() {
            return Err(Settlement::Blocked("filesystem_permission_required"));
        }
    }
    if worktree.exists() {
        // Clears registrations whose directory is already gone, which is what a
        // crash between `worktree add` and its bookkeeping leaves.
        let _ = git(
            repository,
            vec!["worktree".into(), "prune".into()],
            cancellation,
        )
        .await;
        let released = git(
            repository,
            vec![
                "worktree".into(),
                "remove".into(),
                worktree.as_os_str().to_owned(),
            ],
            cancellation,
        )
        .await
        .is_ok();
        if !released {
            if is_empty_directory(worktree) {
                // An empty directory is what `worktree add` leaves when it is
                // interrupted before it writes anything. It holds nothing.
                if tokio::fs::remove_dir_all(worktree).await.is_err() {
                    return Err(Settlement::Blocked("workspace_repair_required"));
                }
            } else if worktree.join(".git").exists() {
                // A live worktree Git would not give up: something in it is
                // uncommitted. That is somebody's, not Exec's.
                return Err(Settlement::Blocked("workspace_has_unsaved_work"));
            } else {
                // Not a worktree and not empty. Exec cannot say what is in it,
                // so it does not get to delete it.
                return Err(Settlement::Blocked("workspace_repair_required"));
            }
        }
    }
    // The branch outlives the directory, so creating it is no longer a given.
    // Whether it may be reset is the same question `refresh` asks, answered the
    // same way.
    let create = match inspect_branch(repository, branch, base_branch, cancellation).await {
        BranchState::Absent => "-b",
        // Reset onto the base branch. Only report commits are being moved off,
        // and they are pinned where a branch cannot lose them.
        BranchState::OnlyReports => "-B",
        BranchState::HoldsWork => return Err(Settlement::Blocked("workspace_has_unsaved_work")),
        BranchState::Unknown => return Err(Settlement::Requeue("workspace_status_failed")),
    };
    match git(
        repository,
        vec![
            "worktree".into(),
            "add".into(),
            create.into(),
            branch.into(),
            worktree.as_os_str().to_owned(),
            base_branch.into(),
        ],
        cancellation,
    )
    .await
    {
        Ok(()) => Ok(()),
        Err(GitFailure::Missing) => Err(Settlement::Blocked("project_unavailable")),
        Err(GitFailure::Denied) => Err(Settlement::Blocked("filesystem_permission_required")),
        Err(GitFailure::Other) => Err(Settlement::Requeue("workspace_creation_failed")),
    }
}

/// Does this directory hold nothing at all?
///
/// A directory Exec cannot read is not empty as far as this is concerned: the
/// answer that leads to deleting something has to be the one that is certain.
fn is_empty_directory(path: &Path) -> bool {
    std::fs::read_dir(path)
        .map(|mut entries| entries.next().is_none())
        .unwrap_or(false)
}

/// Is the recorded workspace still a Git worktree of this repository, on this
/// Run's branch?
///
/// Three separate facts, because a directory can satisfy any two of them and
/// still be wrong: it has to be a worktree at all, its top level has to be this
/// path rather than a parent it happens to sit inside, and its shared object
/// store has to be this repository's. A plain folder left behind by a partial
/// cleanup answers no to all three, which is the case that matters: without
/// this check the report is written into it and the Run reports a workspace
/// that Git does not know about.
pub async fn worktree_is_usable(
    repository: &Path,
    worktree: &Path,
    branch: &str,
    cancellation: &OperationCancellation,
) -> bool {
    if !worktree.join(".git").exists() {
        return false;
    }
    let Ok(top_level) = git_stdout(worktree, ["rev-parse", "--show-toplevel"], cancellation).await
    else {
        return false;
    };
    if !same_path(Path::new(top_level.trim()), worktree) {
        return false;
    }
    let Ok(head) = git_stdout(
        worktree,
        ["symbolic-ref", "--quiet", "--short", "HEAD"],
        cancellation,
    )
    .await
    else {
        return false;
    };
    if head.trim() != branch {
        return false;
    }
    let (Ok(here), Ok(expected)) = (
        common_git_dir(worktree, cancellation).await,
        common_git_dir(repository, cancellation).await,
    ) else {
        return false;
    };
    same_path(&here, &expected)
}

/// The shared object store behind a working directory, as an absolute path.
///
/// `--git-common-dir` answers relative to the directory it was asked in on some
/// Git versions and absolutely on others, so the answer is resolved against
/// that directory rather than assumed.
async fn common_git_dir(
    directory: &Path,
    cancellation: &OperationCancellation,
) -> Result<PathBuf, GitFailure> {
    let reported = git_stdout(directory, ["rev-parse", "--git-common-dir"], cancellation).await?;
    let reported = PathBuf::from(reported.trim());
    Ok(if reported.is_absolute() {
        reported
    } else {
        directory.join(reported)
    })
}

/// Compare two paths by what the filesystem says they are, falling back to the
/// literal comparison when either cannot be resolved.
fn same_path(left: &Path, right: &Path) -> bool {
    match (left.canonicalize(), right.canonicalize()) {
        (Ok(left), Ok(right)) => left == right,
        _ => left == right,
    }
}
