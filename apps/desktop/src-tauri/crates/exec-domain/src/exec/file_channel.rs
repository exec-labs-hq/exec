//! Safe worktree-local paths for daemon-owned file control messages.

use std::collections::BTreeSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use super::{ensure_ignore_rule, resolve_exec_directory};

pub const FILE_CHANNEL_IGNORE_RULE: &str = "runs/";

/// Ensure every repository that Exec opens has the local file-control rule
/// before a run is admitted. The helper preserves an existing ignore file and
/// uses the same symlink-safe resolution as the later worker directory setup.
pub fn ensure_file_control_ignore_rule(root: &Path) -> io::Result<bool> {
    ensure_ignore_rule(root, FILE_CHANNEL_IGNORE_RULE)
}

fn valid_component(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 200
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

fn directory(
    root: &Path,
    run_id: &str,
    worker_id: Option<&str>,
    create: bool,
) -> io::Result<PathBuf> {
    if !valid_component(run_id) || worker_id.is_some_and(|worker| !valid_component(worker)) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "invalid file channel identity",
        ));
    }
    let mut segments = vec![".exec", "runs", run_id];
    if let Some(worker_id) = worker_id {
        segments.extend(["workers", worker_id]);
    }
    resolve_exec_directory(
        root,
        &segments,
        create,
        "the file control directory is not inside the worktree",
    )
}

/// Prepare one worker-owned directory before its process receives `EXEC_RUN_DIR`.
pub fn prepare_worker_directory(root: &Path, run_id: &str, worker_id: &str) -> io::Result<PathBuf> {
    ensure_file_control_ignore_rule(root)?;
    let worker = directory(root, run_id, Some(worker_id), true)?;
    for child in ["outbox", "inbox", "events"] {
        let path = worker.join(child);
        match fs::create_dir(&path) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
        let metadata = fs::symlink_metadata(&path)?;
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "the file control directory is not inside the worktree",
            ));
        }
    }
    Ok(worker)
}

/// Delete only an exact, validated run directory after it has settled.
pub fn remove_run_directory(root: &Path, run_id: &str) -> io::Result<bool> {
    let path = match directory(root, run_id, None, false) {
        Ok(path) => path,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error),
    };
    let metadata = fs::symlink_metadata(&path)?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "the file control directory is not inside the worktree",
        ));
    }
    fs::remove_dir_all(path)?;
    Ok(true)
}

/// Remove run directories no longer backed by a live durable run.
pub fn sweep_orphaned_run_directories(
    root: &Path,
    live_run_ids: &BTreeSet<String>,
) -> io::Result<usize> {
    let runs = match resolve_exec_directory(
        root,
        &[".exec", "runs"],
        false,
        "the file control directory is not inside the worktree",
    ) {
        Ok(path) => path,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(0),
        Err(error) => return Err(error),
    };
    let mut removed = 0;
    for entry in fs::read_dir(&runs)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(run_id) = name.to_str() else {
            continue;
        };
        if !valid_component(run_id) || live_run_ids.contains(run_id) {
            continue;
        }
        let path = entry.path();
        let metadata = fs::symlink_metadata(&path)?;
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            continue;
        }
        fs::remove_dir_all(path)?;
        removed += 1;
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn root() -> PathBuf {
        let root = std::env::temp_dir().join(format!("exec-file-channel-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn creates_one_worker_folder_and_ignores_only_runs() {
        let root = root();
        let worker = prepare_worker_directory(&root, "run_1", "worker_1").unwrap();
        assert!(worker.join("outbox").is_dir());
        assert!(worker.join("inbox").is_dir());
        assert!(worker.join("events").is_dir());
        assert!(fs::read_to_string(root.join(".exec/.gitignore"))
            .unwrap()
            .lines()
            .any(|line| line == FILE_CHANNEL_IGNORE_RULE));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn adds_the_run_rule_to_an_existing_exec_ignore_file() {
        let root = root();
        fs::create_dir(root.join(".exec")).unwrap();
        fs::write(root.join(".exec/.gitignore"), "user-cache/\n").unwrap();

        assert!(ensure_file_control_ignore_rule(&root).unwrap());
        assert_eq!(
            fs::read_to_string(root.join(".exec/.gitignore")).unwrap(),
            "user-cache/\nruns/\n"
        );
        assert!(!ensure_file_control_ignore_rule(&root).unwrap());

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_path_like_ids() {
        let root = root();
        assert!(prepare_worker_directory(&root, "../run", "worker").is_err());
        assert!(prepare_worker_directory(&root, "run", "worker/name").is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
