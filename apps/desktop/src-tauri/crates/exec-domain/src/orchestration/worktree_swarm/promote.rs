//! Bringing a winning worker's work back into the parent worktree.
//!
//! The patch is the diff from the winner's seed commit to its result, so it holds
//! only what the worker changed and applies to a parent that already has the
//! edits the worker was seeded with. `git apply` is all or nothing: a conflict
//! changes nothing, and the winner's worktree is left whole for the parent to inspect.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use super::cow_overlay::cow_clone_children_except;
use super::seed::STUDIO_DIRS;
use super::{args, error, git_in, is_commit_id};
use crate::reliability::ServiceError;

const MAX_CONFLICTS_LISTED: usize = 10;

pub struct PromoteRequest<'a> {
    pub parent_worktree: &'a Path,
    pub parent_drafts: Option<&'a Path>,
    pub winner_worktree: &'a Path,
    pub winner_drafts: Option<&'a Path>,
    pub seed_commit_sha: &'a str,
    pub result_commit_sha: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PromoteReceipt {
    pub applied_commit_sha: String,
    pub changed_files: u32,
}

/// Apply the winner's code, then replace the parent's studio folders with the winner's.
pub async fn promote_rsi_winner(
    request: &PromoteRequest<'_>,
) -> Result<PromoteReceipt, ServiceError> {
    let (seed, result) = (request.seed_commit_sha, request.result_commit_sha);
    if !is_commit_id(seed) || !is_commit_id(result) {
        return Err(error(
            "invalid_winner_path",
            "The winner has no recorded result.",
        ));
    }
    let parent = request.parent_worktree;
    let range = [":(exclude).exec/runs"];
    let patch = git_in(
        parent,
        ["diff", "--binary", seed, result, "--", "."]
            .into_iter()
            .chain(range)
            .map(OsString::from)
            .collect(),
    )
    .await?;
    let names = git_in(parent, args(["diff", "--name-only", seed, result])).await?;
    if !patch.is_empty() {
        apply_patch(parent, &patch).await?;
    }
    let (winner, parent_dir) = (request.winner_worktree.to_path_buf(), parent.to_path_buf());
    let drafts = request
        .winner_drafts
        .zip(request.parent_drafts)
        .map(|(w, p)| (w.to_path_buf(), p.to_path_buf()));
    tokio::task::spawn_blocking(move || sync_studio_dirs(&winner, &parent_dir, drafts))
        .await
        .map_err(|_| error("promotion_failed", "The winner could not be brought back."))?
        .map_err(|_| error("promotion_failed", "The winner could not be brought back."))?;
    Ok(PromoteReceipt {
        applied_commit_sha: result.to_string(),
        changed_files: names.lines().filter(|line| !line.is_empty()).count() as u32,
    })
}

async fn apply_patch(parent: &Path, patch: &str) -> Result<(), ServiceError> {
    let file = tempfile::NamedTempFile::new()
        .map_err(|_| error("promotion_failed", "The patch could not be written."))?;
    std::fs::write(file.path(), patch)
        .map_err(|_| error("promotion_failed", "The patch could not be written."))?;
    let apply = |check: bool| {
        let mut command = args(["apply", "--binary", "--whitespace=nowarn"]);
        if check {
            command.push(OsString::from("--check"));
        }
        command.push(file.path().as_os_str().to_owned());
        command
    };
    if git_in(parent, apply(true)).await.is_err() {
        return Err(conflict(parent, file.path()).await);
    }
    git_in(parent, apply(false)).await.map(|_| ())
}

/// `promotion_conflict`, naming the files that would not apply.
async fn conflict(parent: &Path, patch: &Path) -> ServiceError {
    let stat = vec![
        OsString::from("apply"),
        OsString::from("--numstat"),
        OsString::from("-z"),
        patch.as_os_str().to_owned(),
    ];
    let files: Vec<String> = git_in(parent, stat)
        .await
        .unwrap_or_default()
        .split('\0')
        .filter_map(|record| record.rsplit('\t').next())
        .filter(|name| !name.is_empty())
        .take(MAX_CONFLICTS_LISTED)
        .map(str::to_string)
        .collect();
    ServiceError::new(
        "promotion_conflict",
        format!(
            "The winner's changes no longer apply to this worktree. Its worktree is kept. Files: {}.",
            files.join(", ")
        ),
        false,
    )
}

/// Replace each studio folder in the parent with the winner's, staging beside it
/// first so the parent never holds a half-copied folder.
fn sync_studio_dirs(
    winner: &Path,
    parent: &Path,
    drafts: Option<(PathBuf, PathBuf)>,
) -> std::io::Result<()> {
    for relative in STUDIO_DIRS {
        swap_dir(&winner.join(relative), &parent.join(relative))?;
    }
    if let Some((winner_drafts, parent_drafts)) = drafts {
        swap_dir(&winner_drafts, &parent_drafts)?;
    }
    Ok(())
}

fn swap_dir(source: &Path, destination: &Path) -> std::io::Result<()> {
    if !source.is_dir() {
        return Ok(());
    }
    let staged = sibling(destination, "rsi-new");
    let retired = sibling(destination, "rsi-old");
    let _ = std::fs::remove_dir_all(&staged);
    let _ = std::fs::remove_dir_all(&retired);
    cow_clone_children_except(source, &staged, &["local"])?;
    if destination.exists() {
        std::fs::rename(destination, &retired)?;
        let local = retired.join("local");
        if local.exists() {
            std::fs::rename(&local, staged.join("local"))?;
        }
    }
    std::fs::rename(&staged, destination)?;
    let _ = std::fs::remove_dir_all(&retired);
    Ok(())
}

fn sibling(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.file_name().map(OsString::from).unwrap_or_default();
    name.push(format!(".{suffix}"));
    path.with_file_name(name)
}
