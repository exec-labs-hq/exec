//! Leaving no isolated worktree behind: after a promotion, a stop, or a crash.

use std::collections::HashSet;
use std::path::Path;

use super::{args, error, git_in};
use crate::paths::{drafts_path_for_worktree, rsi_run_dir, VisibleRoots, RSI_DIR};
use crate::reliability::ServiceError;

/// Remove one child worktree: git's record of it, its folder, and its drafts.
/// Repeated cleanup succeeds only when both child paths are gone.
pub(super) async fn remove_child(
    parent: &Path,
    child: &Path,
    child_drafts: &Path,
) -> Result<(), ServiceError> {
    let failed = || error("prune_failed", "Isolated worktrees could not be removed.");
    let remove = vec![
        "worktree".into(),
        "remove".into(),
        "--force".into(),
        child.as_os_str().to_owned(),
    ];
    if git_in(parent, remove).await.is_err() {
        let registered_path = match child.canonicalize() {
            Ok(path) => path,
            Err(failure) if failure.kind() == std::io::ErrorKind::NotFound => child.to_path_buf(),
            Err(_) => return Err(failed()),
        };
        let listed = git_in(parent, args(["worktree", "list", "--porcelain", "-z"]))
            .await
            .map_err(|_| failed())?;
        if listed.split('\0').any(|field| {
            field
                .strip_prefix("worktree ")
                .is_some_and(|path| Path::new(path) == registered_path)
        }) {
            return Err(failed());
        }
    }
    let (child, drafts) = (child.to_path_buf(), child_drafts.to_path_buf());
    tokio::task::spawn_blocking(move || {
        // Attempt both paths even when deleting the first one fails.
        let child_result = remove_directory(&child);
        let drafts_result = remove_directory(&drafts);
        child_result.and(drafts_result)?;
        for directory in [child.parent(), drafts.parent()].into_iter().flatten() {
            match std::fs::remove_dir(directory) {
                Ok(()) => {}
                // Siblings can still own the run folder.
                Err(failure)
                    if matches!(
                        failure.kind(),
                        std::io::ErrorKind::NotFound | std::io::ErrorKind::DirectoryNotEmpty
                    ) => {}
                Err(failure) => return Err(failure),
            }
        }
        Ok(())
    })
    .await
    .map_err(|_| failed())?
    .map_err(|_| failed())
}

fn remove_directory(path: &Path) -> std::io::Result<()> {
    match std::fs::remove_dir_all(path) {
        Err(failure) if failure.kind() == std::io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

/// Remove one isolated worktree, for a worker that was stopped or failed while the
/// others in its cohort race on. Stopping what uses it is the caller's job, and happens first.
pub async fn prune_rsi_worktree(
    parent_worktree: &Path,
    child_worktree: &Path,
) -> Result<(), ServiceError> {
    let drafts = drafts_path_for_worktree(child_worktree).ok_or_else(|| {
        error(
            "invalid_worktree_path",
            "The isolated worktree path is not valid.",
        )
    })?;
    remove_child(parent_worktree, child_worktree, &drafts).await?;
    git_in(parent_worktree, args(["worktree", "prune"]))
        .await
        .map_err(|_| error("prune_failed", "Git could not tidy its worktree records."))?;
    Ok(())
}

/// Remove every isolated worktree of `run_id`, its drafts, and git's records of
/// them. Returns how many worktrees were removed. Stopping the processes and
/// browser tabs that use them is the caller's job, and happens first.
pub async fn prune_rsi_cohort(
    parent_worktree: &Path,
    roots: &VisibleRoots,
    run_id: &str,
) -> Result<u32, ServiceError> {
    let (worktrees, drafts) = (
        rsi_run_dir(&roots.worktrees, run_id),
        rsi_run_dir(&roots.drafts, run_id),
    );
    let children: Vec<_> = std::fs::read_dir(&worktrees)
        .map(|entries| entries.flatten().map(|entry| entry.path()).collect())
        .unwrap_or_default();
    for child in &children {
        let name = child.file_name().unwrap_or_default();
        remove_child(parent_worktree, child, &drafts.join(name)).await?;
    }
    for directory in [worktrees, drafts] {
        match std::fs::remove_dir_all(&directory) {
            Err(failure) if failure.kind() != std::io::ErrorKind::NotFound => {
                return Err(ServiceError::new(
                    "prune_failed",
                    "Isolated worktrees could not be removed.",
                    true,
                ));
            }
            _ => {}
        }
    }
    git_in(parent_worktree, args(["worktree", "prune"]))
        .await
        .map_err(|_| error("prune_failed", "Git could not tidy its worktree records."))?;
    Ok(children.len() as u32)
}

/// Delete every Run folder under `.rsi` whose Run is not in `live_runs`: what a
/// crash or power loss leaves behind. Returns how many Run folders were removed.
pub fn sweep_orphaned_rsi_dirs(
    roots: &VisibleRoots,
    live_runs: &HashSet<String>,
) -> std::io::Result<u32> {
    let mut removed = 0;
    for base in [&roots.worktrees, &roots.drafts] {
        let entries = match std::fs::read_dir(base.join(RSI_DIR)) {
            Ok(entries) => entries,
            Err(failure) if failure.kind() == std::io::ErrorKind::NotFound => continue,
            Err(failure) => return Err(failure),
        };
        for entry in entries.flatten() {
            let live = entry
                .file_name()
                .to_str()
                .is_some_and(|name| live_runs.contains(name));
            if !live {
                if base == &roots.worktrees {
                    retire_git_worktrees(&entry.path());
                }
                std::fs::remove_dir_all(entry.path())?;
                removed += 1;
            }
        }
    }
    Ok(removed)
}

fn retire_git_worktrees(run_dir: &Path) {
    let Ok(children) = std::fs::read_dir(run_dir) else {
        return;
    };
    for child in children.flatten() {
        let Ok(dot_git) = std::fs::read_to_string(child.path().join(".git")) else {
            continue;
        };
        let Some(gitdir) = dot_git.strip_prefix("gitdir:").map(str::trim) else {
            continue;
        };
        let admin = Path::new(gitdir);
        if admin.parent().and_then(|p| p.file_name()) == Some("worktrees".as_ref()) {
            let _ = std::fs::remove_dir_all(admin);
        }
    }
}
