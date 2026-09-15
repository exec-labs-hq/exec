use std::path::Path;

use crate::operation::OperationCancellation;
use crate::store::loops::ClaimedJob;

use super::git::{git, git_stdout};

/// Where a Run's report commit is pinned so it outlives everything else.
///
/// Not a branch. A branch per Run would accumulate in the person's branch list
/// forever and would be offered by every tool that lists branches, and deleting
/// the branch when the workspace is reclaimed would leave the report commit
/// unreachable and eventually collected. A ref outside `refs/heads` is invisible
/// to `git branch`, is never pushed by default, and keeps the commit reachable
/// for as long as the ref exists - which is exactly the report's lifetime.
pub fn report_ref(run_id: &str) -> String {
    format!("{PIN_NAMESPACE}/{}", safe_ref_component(run_id))
}

/// Where every report pin lives, so the reaper can enumerate them without
/// guessing at the shape of the name.
pub const PIN_NAMESPACE: &str = "refs/exec/loop-reports";

/// Reduce an id to something that cannot be read as a ref path or an option.
fn safe_ref_component(value: &str) -> String {
    let cleaned: String = value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '-' || character == '_' {
                character
            } else {
                '-'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "run".to_string()
    } else {
        cleaned
    }
}

/// Commit one Run's report and pin it, returning the commit that holds it.
///
/// Only the report path is staged, so nothing else the repository happens to
/// contain is swept into the commit. Hooks are skipped: a background Run must
/// not execute repository-owned scripts or stall on one waiting for input.
///
/// Idempotent, because this runs after a settlement that can fail. A retry finds
/// the report already committed and byte-identical, so there is nothing to
/// commit; taking that as "no commit" would forget a perfectly good one and
/// leave the workspace unreclaimable forever. The commit that last touched the
/// report path is therefore looked up rather than assumed, and the answer is the
/// same on the first attempt and the fifth.
pub async fn commit_report(
    worktree: &Path,
    relative: &str,
    job: &ClaimedJob,
    cancellation: &OperationCancellation,
) -> Option<String> {
    let message = format!("Exec Loop Run report ({})", job.run.id);
    let staged = git(
        worktree,
        vec!["add".into(), "--".into(), relative.into()],
        cancellation,
    )
    .await
    .is_ok();
    if !staged {
        return None;
    }
    // Nothing staged means the report is already committed exactly as it is
    // now. `commit` would exit non-zero on that, which is not a failure.
    let already_committed = git(
        worktree,
        vec![
            "diff".into(),
            "--cached".into(),
            "--quiet".into(),
            "--".into(),
            relative.into(),
        ],
        cancellation,
    )
    .await
    .is_ok();
    if !already_committed {
        git(
            worktree,
            vec![
                "-c".into(),
                "user.name=Exec".into(),
                "-c".into(),
                "user.email=exec@localhost".into(),
                "-c".into(),
                "commit.gpgsign=false".into(),
                "commit".into(),
                "--no-verify".into(),
                "--only".into(),
                "--message".into(),
                message.into(),
                "--".into(),
                relative.into(),
            ],
            cancellation,
        )
        .await
        .ok()?;
    }
    // The commit that carries the report, asked of Git rather than assumed to
    // be HEAD. On a retry HEAD may have moved on; the report's own commit has
    // not.
    let sha = git_stdout(
        worktree,
        ["log", "--max-count=1", "--format=%H", "--", relative],
        cancellation,
    )
    .await
    .ok()
    .map(|sha| sha.trim().to_string())
    .filter(|sha| sha.len() == 40 && sha.chars().all(|c| c.is_ascii_hexdigit()))?;

    // Pin it. From here the report survives the branch, the worktree, and any
    // pruning Git would otherwise be entitled to do.
    git(
        worktree,
        vec![
            "update-ref".into(),
            report_ref(&job.run.id).into(),
            sha.clone().into(),
        ],
        cancellation,
    )
    .await
    .ok()?;
    Some(sha)
}
