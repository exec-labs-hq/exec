//! Stable, human-readable Goal briefs.

use std::fs;
use std::io;
use std::path::Path;

use super::layout::goal_dir;
use crate::exec::{read_bounded, replace_file_atomic};

pub(crate) const MAX_BRIEF_BYTES: usize = 64 * 1024;
const MARKER: &str = "<!-- exec-goal-brief:v1 -->";

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct GoalBrief {
    pub title: String,
    pub objective: String,
}

impl GoalBrief {
    pub(crate) fn validate(&self) -> io::Result<()> {
        if self.title.trim().is_empty()
            || self.title.contains(['\n', '\r'])
            || self.objective.contains('\r')
            || self.objective.ends_with('\n')
            || self.title.len() + self.objective.len() > MAX_BRIEF_BYTES
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Goal brief is not valid",
            ));
        }
        Ok(())
    }
}

pub(crate) fn render_brief(brief: &GoalBrief) -> io::Result<String> {
    brief.validate()?;
    Ok(format!(
        "{MARKER}\n# {}\n\n## Objective\n\n{}\n",
        brief.title, brief.objective
    ))
}

pub(crate) fn write_brief(root: &Path, slug: &str, brief: &GoalBrief) -> io::Result<()> {
    let directory = goal_dir(root, slug, true)?;
    write_brief_in_dir(&directory, brief)
}

pub(crate) fn write_brief_in_dir(directory: &Path, brief: &GoalBrief) -> io::Result<()> {
    let path = directory.join("brief.md");
    refuse_link(&path)?;
    replace_file_atomic(&path, render_brief(brief)?.as_bytes())
}

pub(crate) fn read_brief(root: &Path, slug: &str) -> io::Result<GoalBrief> {
    let directory = goal_dir(root, slug, false)?;
    read_brief_in_dir(&directory)
}

pub(crate) fn read_brief_in_dir(directory: &Path) -> io::Result<GoalBrief> {
    let path = directory.join("brief.md");
    refuse_link(&path)?;
    let bytes = read_bounded(&path, MAX_BRIEF_BYTES as u64)?;
    let body = std::str::from_utf8(&bytes)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "Goal brief is not UTF-8"))?;
    parse_brief(body)
}

pub(crate) fn brief_from_plan_document(document: &str) -> io::Result<GoalBrief> {
    let mut lines = document.lines();
    let title = lines
        .find_map(|line| line.strip_prefix("# "))
        .filter(|title| !title.trim().is_empty())
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "plan has no title"))?;
    let mut paragraph = Vec::new();
    let mut started = false;
    for line in lines {
        if !started {
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            started = true;
        }
        if line.is_empty() {
            break;
        }
        paragraph.push(line);
    }
    let brief = GoalBrief {
        title: title.to_string(),
        objective: paragraph.join("\n"),
    };
    brief.validate()?;
    Ok(brief)
}

fn parse_brief(body: &str) -> io::Result<GoalBrief> {
    let body = body.strip_prefix(&format!("{MARKER}\n# ")).ok_or_else(|| {
        io::Error::new(io::ErrorKind::InvalidData, "Goal brief marker is missing")
    })?;
    let (title, objective) = body.split_once("\n\n## Objective\n\n").ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            "Goal brief has an invalid format",
        )
    })?;
    let brief = GoalBrief {
        title: title.to_string(),
        objective: objective
            .strip_suffix('\n')
            .unwrap_or(objective)
            .to_string(),
    };
    brief.validate()?;
    Ok(brief)
}

fn refuse_link(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_symlink() => Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Goal brief is a symbolic link",
        )),
        Ok(_) | Err(_) => Ok(()),
    }
}
