//! Run-local planning documents for an explicitly requested planning session.
//!
//! The Goal and Run identity comes from SQLite. This module only projects that
//! identity into a safe, agent-readable document directory. It deliberately
//! does not restore the retired Plan product, its comments, or review jobs.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use super::layout::safe_component;
use crate::exec::{fsync_dir, read_bounded, resolve_exec_directory};

pub(crate) const PLAN_FILE: &str = "plan.md";
pub(crate) const REQUEST_FILE: &str = "request.md";
pub(crate) const MAX_PLANNING_FILE_BYTES: usize = 64 * 1024;

const REQUEST_MARKER: &str = "<!-- exec-planning-request:v1 -->";
const PLAN_SCAFFOLD: &str = "<!-- exec-planning:v1 -->\n# Plan\n\n## Outcome\n\n## Evidence\n\n## Approach\n\n## Steps\n\n## Validation\n\n## Risks\n";

/// Provision the mutable plan and immutable source request for one already
/// materialized Run. Retries preserve agent-authored plan content.
pub(crate) fn provision(
    root: &Path,
    slug: &str,
    run_id: &str,
    request: &str,
) -> io::Result<PathBuf> {
    if request.trim().is_empty() || request.len() > MAX_PLANNING_FILE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "planning request is not valid",
        ));
    }
    let directory = planning_dir(root, slug, run_id, true)?;
    write_immutable(
        &directory.join(REQUEST_FILE),
        format!("{REQUEST_MARKER}\n# Planning request\n\n{request}\n").as_bytes(),
    )?;
    write_initial_plan(&directory.join(PLAN_FILE))?;
    fsync_dir(&directory)?;
    Ok(directory)
}

/// Return the provisioned directory only when its two required documents are
/// safe regular files. This lets a resumed planning session recover the same
/// native-authorized path without recreating anything.
pub(crate) fn existing(root: &Path, slug: &str, run_id: &str) -> io::Result<Option<PathBuf>> {
    let directory = match planning_dir(root, slug, run_id, false) {
        Ok(directory) => directory,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    for name in [REQUEST_FILE, PLAN_FILE] {
        require_regular(&directory.join(name))?;
    }
    Ok(Some(directory))
}

fn planning_dir(root: &Path, slug: &str, run_id: &str, create: bool) -> io::Result<PathBuf> {
    let slug = safe_component(slug);
    let run_id = safe_component(run_id);
    resolve_exec_directory(
        root,
        &[".exec", "goals", &slug, "runs", &run_id, "planning"],
        create,
        "the Run planning directory is not inside the worktree",
    )
}

fn write_immutable(path: &Path, bytes: &[u8]) -> io::Result<()> {
    match OpenOptions::new().write(true).create_new(true).open(path) {
        Ok(mut file) => {
            file.write_all(bytes)?;
            file.sync_all()?;
            fsync_dir(path.parent().expect("planning file has a parent"))
        }
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            require_regular(path)?;
            if read_bounded(path, MAX_PLANNING_FILE_BYTES as u64)? == bytes {
                Ok(())
            } else {
                Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    "immutable planning request already differs",
                ))
            }
        }
        Err(error) => Err(error),
    }
}

fn write_initial_plan(path: &Path) -> io::Result<()> {
    match OpenOptions::new().write(true).create_new(true).open(path) {
        Ok(mut file) => {
            file.write_all(PLAN_SCAFFOLD.as_bytes())?;
            file.sync_all()?;
            fsync_dir(path.parent().expect("planning file has a parent"))
        }
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => require_regular(path),
        Err(error) => Err(error),
    }
}

fn require_regular(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if !metadata.file_type().is_symlink() && metadata.is_file() => Ok(()),
        Ok(_) => Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Run planning file is unsafe",
        )),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;

    use super::{existing, provision, PLAN_FILE, REQUEST_FILE};

    fn root() -> PathBuf {
        let root = std::env::temp_dir().join(format!("exec-run-planning-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn provisions_one_run_local_plan_without_rewriting_agent_content() {
        let root = root();
        let directory = provision(&root, "oauth-device-flow", "run-1", "Add device flow.").unwrap();
        fs::write(directory.join(PLAN_FILE), "# Agent plan\n").unwrap();
        let repeated = provision(&root, "oauth-device-flow", "run-1", "Add device flow.").unwrap();

        assert_eq!(directory, repeated);
        assert!(fs::read_to_string(directory.join(REQUEST_FILE))
            .unwrap()
            .contains("Add device flow."));
        assert_eq!(
            fs::read_to_string(directory.join(PLAN_FILE)).unwrap(),
            "# Agent plan\n"
        );
        assert_eq!(
            existing(&root, "oauth-device-flow", "run-1").unwrap(),
            Some(directory)
        );
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn refuses_a_linked_plan_file() {
        use std::os::unix::fs::symlink;

        let root = root();
        let directory = provision(&root, "oauth-device-flow", "run-1", "Add device flow.").unwrap();
        let outside = root.join("outside.md");
        fs::write(&outside, "outside").unwrap();
        fs::remove_file(directory.join(PLAN_FILE)).unwrap();
        symlink(&outside, directory.join(PLAN_FILE)).unwrap();

        assert!(existing(&root, "oauth-device-flow", "run-1").is_err());
        let _ = fs::remove_dir_all(root);
    }
}
