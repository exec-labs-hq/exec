//! One-time, resumable migration from legacy `.exec` trees.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use super::brief::{brief_from_plan_document, write_brief_in_dir, GoalBrief, MAX_BRIEF_BYTES};
use super::layout::{exec_root, safe_component};
use crate::exec::{fsync_dir, read_bounded};

const STAGING_DIRECTORY: &str = ".goals-migrate";

/// Loop data comes from the durable index, not an id guessed from the filesystem.
pub(crate) struct LoopGoalMetadata {
    pub loop_id: String,
    pub brief: GoalBrief,
}

#[derive(Debug, Eq, PartialEq)]
pub(crate) struct LayoutMigration {
    pub changed: bool,
}

/// Migrate legacy plans and fold known Loop Run directories into the matching
/// Goal. The hidden staging directory is also a recovery point after power loss:
/// a retry resumes it before exposing `.exec/goals`.
pub(crate) fn migrate_legacy_layout(
    root: &Path,
    loop_metadata: &[LoopGoalMetadata],
) -> io::Result<LayoutMigration> {
    let exec = match exec_root(root, false) {
        Ok(path) => path,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Ok(LayoutMigration { changed: false })
        }
        Err(error) => return Err(error),
    };
    let plans = exec.join("plans");
    let goals = exec.join("goals");
    let staging = exec.join(STAGING_DIRECTORY);
    let loops = exec.join("loops");
    validate_directory_if_present(&plans)?;
    validate_directory_if_present(&goals)?;
    validate_directory_if_present(&staging)?;
    validate_directory_if_present(&loops)?;

    let loop_runs = legacy_loop_runs(&loops, loop_metadata)?;
    if goals.exists() {
        if plans.exists() || staging.exists() || !loop_runs.is_empty() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Goal migration has a split legacy tree",
            ));
        }
        return Ok(LayoutMigration { changed: false });
    }

    let stage = if staging.exists() {
        staging
    } else if plans.exists() {
        fs::rename(&plans, &staging)?;
        fsync_dir(&exec)?;
        staging
    } else {
        fs::create_dir(&staging)?;
        staging
    };
    synthesize_plan_briefs(&stage)?;
    fold_loop_runs(&loops, &stage, &loop_runs)?;
    fs::rename(&stage, &goals)?;
    fsync_dir(&exec)?;
    Ok(LayoutMigration { changed: true })
}

fn legacy_loop_runs<'a>(
    loops: &Path,
    metadata: &'a [LoopGoalMetadata],
) -> io::Result<Vec<(PathBuf, &'a LoopGoalMetadata)>> {
    if !loops.exists() {
        return Ok(Vec::new());
    }
    let mut runs = Vec::new();
    for entry in fs::read_dir(loops)? {
        let entry = entry?;
        if entry.file_type()?.is_symlink() || !entry.file_type()?.is_dir() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "legacy Loop is unsafe",
            ));
        }
        let source = entry.path().join("runs");
        if !source.exists() {
            continue;
        }
        validate_directory_if_present(&source)?;
        let loop_id = entry.file_name().to_string_lossy().into_owned();
        let metadata = metadata
            .iter()
            .find(|item| item.loop_id == loop_id)
            .ok_or_else(|| {
                io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "legacy Loop Run has no Goal metadata",
                )
            })?;
        runs.push((source, metadata));
    }
    Ok(runs)
}

fn synthesize_plan_briefs(stage: &Path) -> io::Result<()> {
    for entry in fs::read_dir(stage)? {
        let entry = entry?;
        if entry.file_type()?.is_symlink() || !entry.file_type()?.is_dir() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "legacy Plan is unsafe",
            ));
        }
        let directory = entry.path();
        let slug = entry.file_name().to_string_lossy().into_owned();
        if safe_component(&slug) != slug {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "legacy Plan slug is unsafe",
            ));
        }
        let brief = directory.join("brief.md");
        if brief.exists() {
            validate_regular_file(&brief)?;
            continue;
        }
        let plan_path = directory.join("plan.md");
        validate_regular_file(&plan_path)?;
        let plan = read_bounded(&plan_path, MAX_BRIEF_BYTES as u64)?;
        let plan = std::str::from_utf8(&plan)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "legacy Plan is not UTF-8"))?;
        write_brief_in_dir(&directory, &brief_from_plan_document(plan)?)?;
    }
    Ok(())
}

fn fold_loop_runs(
    loops: &Path,
    stage: &Path,
    loop_runs: &[(PathBuf, &LoopGoalMetadata)],
) -> io::Result<()> {
    for (source, metadata) in loop_runs {
        let slug = safe_component(&metadata.loop_id);
        let goal = stage.join(&slug);
        if !goal.exists() {
            fs::create_dir(&goal)?;
            write_brief_in_dir(&goal, &metadata.brief)?;
        }
        let destination = goal.join("runs");
        if destination.exists() {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "legacy Loop Run would overwrite an existing Goal Run",
            ));
        }
        fs::rename(source, &destination)?;
        fsync_dir(&goal)?;
        if let Some(parent) = source.parent() {
            fsync_dir(parent)?;
            remove_if_empty(parent)?;
        }
    }
    remove_if_empty(loops)
}

fn validate_regular_file(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if !metadata.file_type().is_symlink() && metadata.is_file() => Ok(()),
        Ok(_) => Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "legacy Exec file is not a regular file",
        )),
        Err(error) => Err(error),
    }
}

fn validate_directory_if_present(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
            Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "legacy Exec path is not a directory",
            ))
        }
        Ok(_) => Ok(()),
    }
}

fn remove_if_empty(path: &Path) -> io::Result<()> {
    match fs::remove_dir(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::DirectoryNotEmpty => Ok(()),
        Err(error) => Err(error),
    }
}
