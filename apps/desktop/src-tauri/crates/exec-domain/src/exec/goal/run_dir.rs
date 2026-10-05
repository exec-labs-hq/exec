//! Immutable Run scaffolding and append-only journal entries.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::brief::{render_brief, GoalBrief};
use super::layout::{run_dir, safe_component};
use crate::exec::{fsync_dir, read_bounded, replace_file_atomic, resolve_exec_directory};

pub(crate) const MAX_RUN_FILE_BYTES: usize = 64 * 1024;

/// The runner-owned mutable state for one Run.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunState {
    pub phase: String,
    #[serde(default)]
    pub task_workers: BTreeMap<String, String>,
}

pub(crate) fn scaffold_run(
    root: &Path,
    slug: &str,
    run_id: &str,
    brief: &GoalBrief,
    tasks: &[String],
    state: &RunState,
) -> io::Result<PathBuf> {
    let directory = run_dir(root, slug, run_id, true)?;
    resolve_exec_directory(
        root,
        &[
            ".exec",
            "goals",
            &safe_component(slug),
            "runs",
            &safe_component(run_id),
            "journal",
        ],
        true,
        "the Run journal is not inside the worktree",
    )?;
    resolve_exec_directory(
        root,
        &[
            ".exec",
            "goals",
            &safe_component(slug),
            "runs",
            &safe_component(run_id),
            "reports",
        ],
        true,
        "the Run reports directory is not inside the worktree",
    )?;

    write_immutable_file(&directory.join("brief.md"), render_brief(brief)?.as_bytes())?;
    write_immutable_file(&directory.join("tasks.md"), render_tasks(tasks)?.as_bytes())?;
    write_initial_state(&directory.join("state.json"), &state_bytes(state)?)?;
    Ok(directory)
}

/// Replace mutable runner state atomically after the corresponding journal entry
/// has been made durable.
pub(crate) fn write_state(
    root: &Path,
    slug: &str,
    run_id: &str,
    state: &RunState,
) -> io::Result<()> {
    let directory = run_dir(root, slug, run_id, false)?;
    let path = directory.join("state.json");
    refuse_link(&path)?;
    replace_file_atomic(&path, &state_bytes(state)?)
}

#[cfg(test)]
pub(crate) fn read_state_in_dir(directory: &Path) -> io::Result<RunState> {
    let path = directory.join("state.json");
    refuse_link(&path)?;
    let bytes = read_bounded(&path, MAX_RUN_FILE_BYTES as u64)?;
    serde_json::from_slice(&bytes)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "Run state is not valid JSON"))
}

/// Create one journal record exactly once. A retry cannot rewrite a prior
/// decision, and a caller that races another writer receives `AlreadyExists`.
pub(crate) fn append_journal(
    root: &Path,
    slug: &str,
    run_id: &str,
    sequence: u32,
    kind: &str,
    body: &str,
) -> io::Result<PathBuf> {
    if sequence == 0 || body.is_empty() || body.len() > MAX_RUN_FILE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "journal entry is not valid",
        ));
    }
    let slug = safe_component(slug);
    let run_id = safe_component(run_id);
    let journal = resolve_exec_directory(
        root,
        &[".exec", "goals", &slug, "runs", &run_id, "journal"],
        false,
        "the Run journal is not inside the worktree",
    )?;
    let path = journal.join(format!("{sequence:04}_{}.md", safe_component(kind)));
    write_new_file(&path, body.as_bytes())?;
    fsync_dir(&journal)?;
    Ok(path)
}

fn render_tasks(tasks: &[String]) -> io::Result<String> {
    let mut rendered = String::from("# Tasks\n\n");
    for (position, task) in tasks.iter().enumerate() {
        if task.trim().is_empty()
            || task.contains("[ ]")
            || task.contains("[x]")
            || task.contains("[X]")
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Run tasks must not contain checkboxes",
            ));
        }
        writeln!(rendered, "{}. {task}", position + 1)
            .map_err(|_| io::Error::other("could not render Run tasks"))?;
    }
    if rendered.len() > MAX_RUN_FILE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Run tasks exceed their bound",
        ));
    }
    Ok(rendered)
}

fn state_bytes(state: &RunState) -> io::Result<Vec<u8>> {
    if state.phase.trim().is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Run phase is required",
        ));
    }
    let bytes = serde_json::to_vec_pretty(state).map_err(io::Error::other)?;
    if bytes.len() > MAX_RUN_FILE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Run state exceeds its bound",
        ));
    }
    Ok(bytes)
}

fn write_initial_state(path: &Path, bytes: &[u8]) -> io::Result<()> {
    match OpenOptions::new().write(true).create_new(true).open(path) {
        Ok(mut file) => {
            file.write_all(bytes)?;
            file.sync_all()?;
            fsync_dir(path.parent().expect("Run state has a parent"))
        }
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            refuse_link(path)?;
            Ok(())
        }
        Err(error) => Err(error),
    }
}

fn write_immutable_file(path: &Path, bytes: &[u8]) -> io::Result<()> {
    match OpenOptions::new().write(true).create_new(true).open(path) {
        Ok(mut file) => {
            file.write_all(bytes)?;
            file.sync_all()?;
            fsync_dir(path.parent().expect("Run file has a parent"))
        }
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            refuse_link(path)?;
            if read_bounded(path, MAX_RUN_FILE_BYTES as u64)? == bytes {
                Ok(())
            } else {
                Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    "immutable Run file already differs",
                ))
            }
        }
        Err(error) => Err(error),
    }
}

fn write_new_file(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

fn refuse_link(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_symlink() => Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Run file is a symbolic link",
        )),
        Ok(_) | Err(_) => Ok(()),
    }
}
