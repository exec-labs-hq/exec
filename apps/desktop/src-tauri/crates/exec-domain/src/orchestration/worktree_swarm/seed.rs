//! Filling a fresh child worktree with the parent's state.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use super::cow_overlay::{cow_clone_children_except, cow_clone_tree, is_contained};
use super::{args, error, git_in};
use crate::reliability::ServiceError;

/// Workspace state git does not carry, cloned from parent to child when present.
const OVERLAY: [&str; 13] = [
    ".exec/plans",
    "canvases",
    ".exec/canvases",
    ".exec/design",
    "editor",
    ".exec/editor",
    "artifacts",
    ".exec/artifacts",
    ".env",
    ".env.local",
    ".env.development",
    ".env.test",
    "node_modules",
];
/// Folders whose `local` child holds lock sockets, which are never cloned.
pub(super) const STUDIO_DIRS: [&str; 7] = [
    "canvases",
    ".exec/canvases",
    ".exec/design",
    "editor",
    ".exec/editor",
    "artifacts",
    ".exec/artifacts",
];
const WIRING_DIRS: [&str; 2] = [".exec/design", ".exec/editor"];
const NEVER_CLONED: &[&str] = &["local"];
/// Where a run keeps its own working files, which a child never inherits.
const RUN_FILES: &str = ".exec/runs";
const MAX_UNTRACKED_FILES: usize = 500;
const MAX_UNTRACKED_BYTES: u64 = 100 * 1024 * 1024;

fn io_failure(_: std::io::Error) -> ServiceError {
    error(
        "worktree_seed_failed",
        "The isolated worktree could not be prepared.",
    )
}

/// Apply the parent's tracked edits, clone its untracked state, and commit the result.
pub(super) async fn seed(
    parent: &Path,
    child: &Path,
    child_drafts: &Path,
    from_head: bool,
) -> Result<String, ServiceError> {
    if from_head {
        carry_tracked_edits(parent, child).await?;
    }
    let (parent_path, child_path, drafts) = (
        parent.to_path_buf(),
        child.to_path_buf(),
        child_drafts.to_path_buf(),
    );
    let untracked = if from_head {
        untracked_files(parent).await?
    } else {
        Vec::new()
    };
    tokio::task::spawn_blocking(move || overlay(&parent_path, &child_path, &drafts, &untracked))
        .await
        .map_err(|_| {
            error(
                "worktree_seed_failed",
                "The isolated worktree could not be prepared.",
            )
        })?
        .map_err(io_failure)?;
    commit_all(child, "exec-rsi: seed").await
}

/// The parent's uncommitted edits to tracked files, applied to the child.
async fn carry_tracked_edits(parent: &Path, child: &Path) -> Result<(), ServiceError> {
    let diff = git_in(
        parent,
        args([
            "diff",
            "HEAD",
            "--binary",
            "--",
            ".",
            ":(exclude).exec/runs",
        ]),
    )
    .await?;
    if diff.is_empty() {
        return Ok(());
    }
    let patch = tempfile::NamedTempFile::new().map_err(io_failure)?;
    std::fs::write(patch.path(), diff).map_err(io_failure)?;
    let apply = vec![
        OsString::from("apply"),
        OsString::from("--binary"),
        OsString::from("--whitespace=nowarn"),
        patch.path().as_os_str().to_owned(),
    ];
    git_in(child, apply).await.map(|_| ())
}

/// The parent's untracked, not ignored files, relative to it.
async fn untracked_files(parent: &Path) -> Result<Vec<PathBuf>, ServiceError> {
    let listing = git_in(
        parent,
        args(["ls-files", "--others", "--exclude-standard", "-z"]),
    )
    .await?;
    Ok(listing
        .split('\0')
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .filter(|path| is_contained(path))
        .filter(|path| !path.starts_with(RUN_FILES) && !path.starts_with("node_modules"))
        .filter(|path| !is_studio_local_path(path))
        .take(MAX_UNTRACKED_FILES)
        .collect())
}

fn overlay(
    parent: &Path,
    child: &Path,
    child_drafts: &Path,
    untracked: &[PathBuf],
) -> std::io::Result<()> {
    for target in OVERLAY {
        let source = parent.join(target);
        let Ok(meta) = std::fs::symlink_metadata(&source) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        let destination = child.join(target);
        if meta.is_dir() && WIRING_DIRS.contains(&target) {
            clone_wiring_dir(&source, &destination)?;
        } else if meta.is_dir() && STUDIO_DIRS.contains(&target) {
            cow_clone_children_except(&source, &destination, NEVER_CLONED)?;
        } else {
            cow_clone_tree(&source, &destination)?;
        }
    }
    for relative in untracked {
        let source = parent.join(relative);
        let small = std::fs::symlink_metadata(&source)
            .is_ok_and(|m| m.is_file() && m.len() <= MAX_UNTRACKED_BYTES);
        if small {
            cow_clone_tree(&source, &child.join(relative))?;
        }
    }
    if let Some(drafts) = crate::paths::drafts_path_for_worktree(parent).filter(|path| {
        std::fs::symlink_metadata(path).is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink())
    }) {
        clone_drafts_dir(&drafts, child_drafts)?;
    }
    Ok(())
}

fn is_studio_local_path(path: &Path) -> bool {
    STUDIO_DIRS
        .iter()
        .any(|dir| path.starts_with(Path::new(dir).join("local")))
        || WIRING_DIRS.iter().any(|dir| {
            path.starts_with(dir)
                && path.components().any(|part| {
                    part.as_os_str() == "local"
                        || part.as_os_str().to_string_lossy().starts_with(".studio-")
                })
        })
}

fn clone_wiring_dir(source: &Path, destination: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(destination)?;
    for entry in std::fs::read_dir(source)? {
        let entry = entry?;
        let name = entry.file_name();
        let text = name.to_string_lossy();
        if NEVER_CLONED.contains(&text.as_ref()) || text.starts_with('.') {
            continue;
        }
        let src_child = entry.path();
        let meta = std::fs::symlink_metadata(&src_child)?;
        if meta.file_type().is_symlink() {
            continue;
        }
        let dst_child = destination.join(&name);
        if meta.is_dir() {
            cow_clone_children_except(&src_child, &dst_child, NEVER_CLONED)?;
        } else {
            cow_clone_tree(&src_child, &dst_child)?;
        }
    }
    Ok(())
}

fn clone_drafts_dir(drafts: &Path, child_drafts: &Path) -> std::io::Result<()> {
    cow_clone_children_except(drafts, child_drafts, &[".exec", "local"])?;
    let exec_src = drafts.join(".exec");
    if std::fs::symlink_metadata(&exec_src).is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink())
    {
        for name in ["design", "editor"] {
            let src = exec_src.join(name);
            if std::fs::symlink_metadata(&src)
                .is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink())
            {
                clone_wiring_dir(&src, &child_drafts.join(".exec").join(name))?;
            }
        }
    }
    Ok(())
}

/// Commit every change in `worktree` on its detached HEAD and return the commit.
///
/// Run files and `node_modules` are unstaged first, so they are never committed
/// whether or not the repository ignores them. (An exclude pathspec for an
/// ignored folder makes `git add` fail, so the exclusion is a reset instead.)
/// Runs without hooks and without signing, under a fixed identity, so it can
/// neither prompt nor fail on a person's git configuration.
pub(super) async fn commit_all(worktree: &Path, message: &str) -> Result<String, ServiceError> {
    git_in(worktree, args(["add", "-A"])).await?;
    git_in(
        worktree,
        args(["reset", "-q", "--", RUN_FILES, "node_modules"]),
    )
    .await?;
    let mut commit = args([
        "-c",
        "user.name=Exec",
        "-c",
        "user.email=exec@localhost",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "--allow-empty",
        "--no-verify",
        "-m",
    ]);
    commit.push(OsString::from(message));
    git_in(worktree, commit).await?;
    git_in(worktree, args(["rev-parse", "HEAD"]))
        .await
        .map(|sha| sha.trim().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overlay_clones_editor_and_wiring_while_skipping_local_and_symlinks() {
        let tmp = tempfile::tempdir().unwrap();
        let parent = tmp.path().join("exec/worktrees/repo/parent");
        let child = tmp.path().join("exec/worktrees/repo/child");
        let child_drafts = tmp.path().join("exec/drafts/repo/child");
        std::fs::create_dir_all(parent.join("editor/reel/media")).unwrap();
        std::fs::write(parent.join("editor/reel/canvas.json"), b"{}").unwrap();
        std::fs::create_dir_all(parent.join("editor/local")).unwrap();
        std::fs::write(parent.join("editor/local/lock.sock"), b"x").unwrap();
        for kind in ["design", "editor"] {
            let base = parent.join(".exec").join(kind).join("reel");
            std::fs::create_dir_all(base.join("generations")).unwrap();
            std::fs::write(base.join("generations/g1.json"), b"{}").unwrap();
            std::fs::create_dir_all(base.join("local")).unwrap();
            std::fs::write(base.join("local/ydoc.bin"), b"lock").unwrap();
        }
        overlay(&parent, &child, &child_drafts, &[]).unwrap();
        assert!(child.join("editor/reel/canvas.json").is_file());
        assert!(!child.join("editor/local").exists());
        assert!(child
            .join(".exec/editor/reel/generations/g1.json")
            .is_file());
        assert!(child
            .join(".exec/design/reel/generations/g1.json")
            .is_file());
        assert!(!child.join(".exec/editor/reel/local").exists());
        assert!(!child.join(".exec/design/reel/local").exists());
    }
}
