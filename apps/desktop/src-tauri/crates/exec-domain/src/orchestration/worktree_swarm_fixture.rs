//! A real git repository standing in for a parent worktree, and helpers to drive it.

use std::fs;
use std::path::{Path, PathBuf};

use super::worktree_swarm::{create_rsi_child_worktree, CreatedRsiWorktree, RsiWorktreeSpec};
use crate::git::git_raw;
use crate::paths::{allocate_worktree_path, VisibleRoots};

pub(super) struct Parent {
    pub(super) _home: tempfile::TempDir,
    pub(super) roots: VisibleRoots,
    pub(super) path: PathBuf,
}

pub(super) async fn git(path: &Path, args: &[&str]) -> String {
    git_raw(path, args)
        .await
        .unwrap_or_else(|e| panic!("git {args:?}: {}", e.message))
}

pub(super) fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

pub(super) fn read(path: &Path) -> String {
    fs::read_to_string(path).unwrap()
}

/// A repository with one commit holding `src/lib.rs` and `README.md`.
pub(super) async fn parent() -> Parent {
    let home = tempfile::tempdir().unwrap();
    let roots = VisibleRoots::from_home(home.path());
    let path = allocate_worktree_path(&roots, "repo", "abc12345", "thread_1");
    fs::create_dir_all(&path).unwrap();
    git(&path, &["init", "-q"]).await;
    write(&path.join("src/lib.rs"), "fn main() {}\n");
    write(&path.join("README.md"), "docs\n");
    write(&path.join(".gitignore"), ".env*\nnode_modules/\n");
    git(&path, &["add", "-A"]).await;
    git(
        &path,
        &[
            "-c",
            "user.name=T",
            "-c",
            "user.email=t@t",
            "commit",
            "-q",
            "-m",
            "init",
        ],
    )
    .await;
    Parent {
        _home: home,
        roots,
        path,
    }
}

pub(super) async fn create(
    parent: &Parent,
    worker: &str,
    slot: u8,
    base: Option<&str>,
) -> CreatedRsiWorktree {
    create_rsi_child_worktree(&RsiWorktreeSpec {
        visible_roots: &parent.roots,
        parent_worktree: &parent.path,
        run_id: "run_1",
        worker_id: worker,
        slot_index: slot,
        base_commit_sha: base,
    })
    .await
    .unwrap()
}
