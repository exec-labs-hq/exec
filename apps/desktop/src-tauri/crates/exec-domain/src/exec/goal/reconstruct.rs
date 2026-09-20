//! Test-only proof that `.exec/goals` retains durable Goal and Run facts.

#![cfg(test)]

use std::fs;
use std::io;
use std::path::Path;

use super::artifacts::{read_journal_page, JournalEntry, RunArtifactRef};
use super::brief::{read_brief_in_dir, GoalBrief};
use super::identity::{read_goal_identity_in_dir, read_run_identity_in_dir};
use super::layout::{exec_root, goal_dir, safe_component};
use super::run_dir::{read_state_in_dir, RunState, MAX_RUN_FILE_BYTES};
use crate::exec::read_bounded;
use crate::goal::GoalSlug;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct ReconstructedGoal {
    pub slug: String,
    pub key: Option<String>,
    pub brief: GoalBrief,
    pub runs: Vec<ReconstructedRun>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct ReconstructedRun {
    pub id: String,
    pub attempt_no: Option<i64>,
    pub state: RunState,
    pub brief: GoalBrief,
    pub journal: Vec<JournalEntry>,
    pub report: Option<String>,
    pub worker_liveness: ReconstructedWorkerLiveness,
}

/// Disk retains worker snapshots but never a live host session or process.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum ReconstructedWorkerLiveness {
    Unavailable,
}

pub(crate) fn reconstruct(root: &Path) -> io::Result<Vec<ReconstructedGoal>> {
    let exec = match exec_root(root, false) {
        Ok(path) => path,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let goals = exec.join("goals");
    match fs::symlink_metadata(&goals) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Goal directory is unsafe",
            ));
        }
        Ok(_) => {}
    }
    let mut goals_on_disk = Vec::new();
    for entry in fs::read_dir(goals)? {
        let entry = entry?;
        let slug = entry.file_name().to_string_lossy().into_owned();
        if safe_component(&slug) != slug
            || entry.file_type()?.is_symlink()
            || !entry.file_type()?.is_dir()
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Goal directory is unsafe",
            ));
        }
        let directory = goal_dir(root, &slug, false)?;
        goals_on_disk.push(ReconstructedGoal {
            slug,
            key: read_goal_identity_in_dir(&directory)?.map(|identity| identity.key),
            brief: read_brief_in_dir(&directory)?,
            runs: reconstruct_runs(root, &directory)?,
        });
    }
    goals_on_disk.sort_by(|left, right| left.slug.cmp(&right.slug));
    Ok(goals_on_disk)
}

fn reconstruct_runs(root: &Path, goal: &Path) -> io::Result<Vec<ReconstructedRun>> {
    let directory = goal.join("runs");
    if !directory.exists() {
        return Ok(Vec::new());
    }
    let metadata = fs::symlink_metadata(&directory)?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Run directory is unsafe",
        ));
    }
    let mut runs = Vec::new();
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let id = entry.file_name().to_string_lossy().into_owned();
        if safe_component(&id) != id
            || entry.file_type()?.is_symlink()
            || !entry.file_type()?.is_dir()
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Run directory is unsafe",
            ));
        }
        let directory = entry.path();
        runs.push(ReconstructedRun {
            attempt_no: read_run_identity_in_dir(&directory)?.map(|identity| identity.attempt_no),
            brief: read_brief_in_dir(&directory)?,
            journal: reconstruct_journal(root, &goal_slug(goal)?, &id)?,
            id,
            state: read_state_in_dir(&directory)?,
            report: read_optional_report(&directory)?,
            worker_liveness: ReconstructedWorkerLiveness::Unavailable,
        });
    }
    runs.sort_by(|left, right| left.id.cmp(&right.id));
    Ok(runs)
}

fn goal_slug(goal: &Path) -> io::Result<GoalSlug> {
    let slug = goal
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "Goal directory is unsafe"))?;
    GoalSlug::parse(slug)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "Goal directory is unsafe"))
}

fn reconstruct_journal(
    root: &Path,
    slug: &GoalSlug,
    run_id: &str,
) -> io::Result<Vec<JournalEntry>> {
    let run = RunArtifactRef::new(slug.clone(), run_id.to_owned())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "Run directory is unsafe"))?;
    let mut entries = Vec::new();
    let mut cursor = None;
    loop {
        let page = read_journal_page(root, &run, cursor.as_ref())?;
        entries.extend(page.entries);
        let Some(next) = page.next else {
            return Ok(entries);
        };
        cursor = Some(next);
    }
}

fn read_optional_report(directory: &Path) -> io::Result<Option<String>> {
    let path = directory.join("report.md");
    match fs::symlink_metadata(&path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => Err(
            io::Error::new(io::ErrorKind::InvalidData, "Run report is unsafe"),
        ),
        Ok(_) => String::from_utf8(read_bounded(&path, MAX_RUN_FILE_BYTES as u64)?)
            .map(Some)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "Run report is not UTF-8")),
    }
}
