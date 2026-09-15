use std::ffi::OsString;
use std::path::Path;

use crate::operation::policy;
use crate::operation::process::{self, ProcessSpec};
use crate::operation::OperationCancellation;

use super::git::git;
use super::settlement::Settlement;

/// Free space below which a new workspace is not started.
///
/// A checkout plus whatever is built in it is the largest thing Exec puts on
/// somebody's disk, and filling a disk breaks far more than Exec. Two gigabytes
/// is not a promise that the workspace will fit; it is the point at which
/// guessing stops being reasonable and a person should be told.
const MINIMUM_FREE_BYTES: u64 = 2 * 1024 * 1024 * 1024;

/// Is there enough disk to responsibly start a new workspace?
///
/// The nearest existing ancestor is measured, because the workspace directory
/// does not exist yet and a filesystem is only answerable about paths that do.
/// A question that cannot be answered is not a refusal: unknown free space is
/// not the same as no free space, and blocking Runs on a failed `statvfs` would
/// be a fault of its own.
pub fn disk_allows_a_workspace(worktree: &Path) -> Result<(), Settlement> {
    let mut probe = worktree.parent();
    while let Some(path) = probe {
        if path.exists() {
            break;
        }
        probe = path.parent();
    }
    let Some(path) = probe else {
        return Ok(());
    };
    match crate::store::migrations::available_space(path) {
        Ok(free) if free < MINIMUM_FREE_BYTES => {
            Err(Settlement::Blocked("insufficient_disk_space"))
        }
        _ => Ok(()),
    }
}

/// Dependency directories worth carrying into a new workspace.
///
/// Top level only, and only these names. Walking a repository looking for
/// caches is unbounded work on somebody's disk, and a guess about what is
/// reproducible is a guess about what is safe to lose.
const DEPENDENCY_CACHES: [&str; 7] = [
    "node_modules",
    ".venv",
    "venv",
    "target",
    "vendor",
    "Pods",
    ".gradle",
];

/// Give a new workspace the dependency caches the main checkout already has,
/// for free.
///
/// A copy-on-write clone shares the blocks until something writes to them, so a
/// gigabyte of `node_modules` costs kilobytes of metadata and arrives instantly.
/// That is the difference between a workspace something can work in and one that
/// spends its first minutes rebuilding what already exists next door.
///
/// Deliberately clone-or-nothing. `cp -c` and `--reflink=always` fail rather
/// than fall back to a real copy, so on a filesystem that cannot share blocks
/// this does nothing at all instead of quietly duplicating a gigabyte per Run -
/// which is the exact cost this whole ownership change exists to remove.
///
/// Every step is best effort. A Run whose workspace has no warm cache is a
/// slower Run, not a failed one.
pub async fn seed_dependency_caches(
    repository: &Path,
    worktree: &Path,
    cancellation: &OperationCancellation,
) {
    for name in DEPENDENCY_CACHES {
        let source = repository.join(name);
        let destination = worktree.join(name);
        if !source.is_dir() || destination.exists() {
            continue;
        }
        // Asked of Git, not assumed from the name: a repository that tracks a
        // `vendor` directory has already been given it by the checkout, and
        // cloning over tracked content would be a change nobody made.
        if git(
            repository,
            vec!["check-ignore".into(), "--quiet".into(), name.into()],
            cancellation,
        )
        .await
        .is_err()
        {
            continue;
        }
        let _ = clone_directory(&source, &destination, cancellation).await;
    }
}

#[cfg(target_os = "macos")]
fn clone_arguments(source: &Path, destination: &Path) -> Vec<OsString> {
    vec![
        "-Rc".into(),
        source.as_os_str().to_owned(),
        destination.as_os_str().to_owned(),
    ]
}

#[cfg(all(unix, not(target_os = "macos")))]
fn clone_arguments(source: &Path, destination: &Path) -> Vec<OsString> {
    vec![
        "-R".into(),
        "--reflink=always".into(),
        source.as_os_str().to_owned(),
        destination.as_os_str().to_owned(),
    ]
}

#[cfg(unix)]
async fn clone_directory(
    source: &Path,
    destination: &Path,
    cancellation: &OperationCancellation,
) -> Result<(), ()> {
    let output = process::run(
        ProcessSpec::new("cp", policy::WORKTREE).args(clone_arguments(source, destination)),
        Some(cancellation.clone()),
    )
    .await
    .map_err(|_| ())?;
    if output.exit_code == Some(0) {
        Ok(())
    } else {
        // A partial clone is worse than none: it looks like a cache and is not
        // one. Nothing here was tracked, so removing it loses nothing.
        let _ = tokio::fs::remove_dir_all(destination).await;
        Err(())
    }
}

/// Windows has block sharing on ReFS and not on NTFS, and no `cp` to ask for
/// it. Doing nothing is the correct behavior for a platform that cannot promise
/// the copy is free.
#[cfg(not(unix))]
async fn clone_directory(
    _source: &Path,
    _destination: &Path,
    _cancellation: &OperationCancellation,
) -> Result<(), ()> {
    Err(())
}
