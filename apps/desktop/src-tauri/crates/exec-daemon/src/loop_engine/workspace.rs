//! The Git half of a session start: which commit the work tree starts from,
//! whether a work tree already there is ours, and making it.
//!
//! Every function here is safe to call again after a crash. A work tree is made
//! once, adopted when it is provably this start's, and left alone when it is not.

use std::path::Path;
use std::time::Duration;

use exec_domain::loops::failure::PauseCode;
use exec_domain::repository_operations::{remote_default_branch, valid_branch_name};
use exec_domain::sessions::effects::{Reservation, ResolvedBase, StartFailure, WorktreeCheck};
use exec_domain::sessions::worker::CancelToken;

use super::process::{git, RunError};

const QUICK: Duration = Duration::from_secs(30);
const NETWORK: Duration = Duration::from_secs(120);

/// A failure Git reported, put into the words of the pause taxonomy.
fn classify(error: RunError, fallback: PauseCode) -> StartFailure {
    match error {
        RunError::Cancelled => StartFailure::new(fallback, "the start was cancelled"),
        RunError::TimedOut => {
            StartFailure::new(PauseCode::NetworkUnavailable, "Git did not answer in time")
        }
        RunError::Failed(stderr) => {
            let lower = stderr.to_lowercase();
            let code = if [
                "authentication failed",
                "permission denied",
                "could not read username",
            ]
            .iter()
            .any(|needle| lower.contains(needle))
            {
                PauseCode::GitAuthFailed
            } else if [
                "could not resolve host",
                "connection timed out",
                "unable to access",
                "network is unreachable",
            ]
            .iter()
            .any(|needle| lower.contains(needle))
            {
                PauseCode::NetworkUnavailable
            } else {
                fallback
            };
            StartFailure::new(code, stderr)
        }
    }
}

/// The commit the default branch points at now, so every replay starts from the same one.
///
/// A failed fetch is not fatal while a local copy of the branch exists: the
/// Loop then works from what the machine has, exactly as a person offline would.
pub(super) fn resolve_base(
    repository: &Path,
    persisted_default: &str,
    cancel: &CancelToken,
) -> Result<ResolvedBase, StartFailure> {
    let remote_head = git(
        Some(repository),
        &[
            "symbolic-ref",
            "--quiet",
            "--short",
            "refs/remotes/origin/HEAD",
        ],
        QUICK,
        cancel,
    )
    .ok()
    .and_then(|output| remote_default_branch(&output));
    let branch = remote_head.unwrap_or_else(|| persisted_default.to_string());
    if !valid_branch_name(&branch) {
        return Err(StartFailure::new(
            PauseCode::BaseBranchMissing,
            format!("the default branch name {branch:?} is not valid"),
        ));
    }
    let fetched = git(Some(repository), &["fetch", "origin"], NETWORK, cancel);
    if let Err(RunError::Cancelled) = fetched {
        return Err(classify(RunError::Cancelled, PauseCode::NetworkUnavailable));
    }
    for reference in [format!("origin/{branch}"), branch.clone()] {
        let spec = format!("{reference}^{{commit}}");
        if let Ok(output) = git(
            Some(repository),
            &["rev-parse", "--verify", &spec],
            QUICK,
            cancel,
        ) {
            return Ok(ResolvedBase {
                sha: output.trim().to_string(),
            });
        }
    }
    // Nothing to start from. Say why the fetch failed when it did, because
    // that, and not the missing branch, is what the person can fix.
    Err(match fetched {
        Err(error) => classify(error, PauseCode::BaseBranchMissing),
        Ok(_) => StartFailure::new(
            PauseCode::BaseBranchMissing,
            format!("the branch {branch} does not exist"),
        ),
    })
}

fn branch_exists(repository: &Path, branch: &str, cancel: &CancelToken) -> bool {
    let reference = format!("refs/heads/{branch}");
    git(
        Some(repository),
        &["rev-parse", "--verify", "--quiet", &reference],
        QUICK,
        cancel,
    )
    .is_ok()
}

/// What is at a reserved path after a crash.
pub(super) fn verify_worktree(
    repository: &Path,
    reservation: &Reservation,
    base_sha: &str,
    cancel: &CancelToken,
) -> WorktreeCheck {
    let path = Path::new(&reservation.path);
    if !path.exists() {
        // A branch with no directory is a half-made work tree. Do not guess.
        return if branch_exists(repository, &reservation.branch, cancel) {
            WorktreeCheck::Preserve
        } else {
            WorktreeCheck::Create
        };
    }
    let Ok(canonical) = path.canonicalize() else {
        return WorktreeCheck::Preserve;
    };
    let registered = git(
        Some(repository),
        &["worktree", "list", "--porcelain"],
        QUICK,
        cancel,
    )
    .map(|listing| {
        listing
            .lines()
            .filter_map(|line| line.strip_prefix("worktree "))
            .any(|listed| {
                Path::new(listed)
                    .canonicalize()
                    .is_ok_and(|listed| listed == canonical)
            })
    })
    .unwrap_or(false);
    let on_branch = git(
        Some(path),
        &["symbolic-ref", "--short", "HEAD"],
        QUICK,
        cancel,
    )
    .is_ok_and(|head| head.trim() == reservation.branch);
    let descends = git(
        Some(path),
        &["merge-base", "--is-ancestor", base_sha, "HEAD"],
        QUICK,
        cancel,
    )
    .is_ok();
    if registered && on_branch && descends {
        WorktreeCheck::Adopt
    } else {
        WorktreeCheck::Preserve
    }
}

/// `git worktree add -b <branch> <path> <base>`, inside the roots Exec owns.
pub(super) fn create_worktree(
    repository: &Path,
    reservation: &Reservation,
    base_sha: &str,
    cancel: &CancelToken,
) -> Result<(), StartFailure> {
    if !valid_branch_name(&reservation.branch) {
        return Err(StartFailure::new(
            PauseCode::WorkspaceUnavailable,
            "the branch name is not valid",
        ));
    }
    if let Some(parent) = Path::new(&reservation.path).parent() {
        std::fs::create_dir_all(parent).map_err(|error| {
            StartFailure::new(
                PauseCode::WorkspaceUnavailable,
                format!("the work tree folder could not be made: {error}"),
            )
        })?;
    }
    git(
        Some(repository),
        &[
            "-c",
            "checkout.workers=0",
            "worktree",
            "add",
            "-b",
            &reservation.branch,
            &reservation.path,
            base_sha,
        ],
        NETWORK,
        cancel,
    )
    .map(|_| ())
    .map_err(|error| classify(error, PauseCode::WorkspaceUnavailable))
}

#[cfg(test)]
#[path = "workspace_tests.rs"]
mod tests;
