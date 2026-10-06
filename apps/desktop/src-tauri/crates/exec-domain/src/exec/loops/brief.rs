//! Stable, human-readable Loop briefs.

use std::fs;
use std::io;
use std::path::Path;

use super::layout::loop_dir;
use crate::exec::{read_bounded, replace_file_atomic};

pub(crate) const MAX_BRIEF_BYTES: usize = 64 * 1024;
const MARKER: &str = "<!-- exec-goal-brief:v1 -->";

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct LoopBrief {
    pub title: String,
    pub objective: String,
}

impl LoopBrief {
    pub(crate) fn validate(&self) -> io::Result<()> {
        if self.title.trim().is_empty()
            || self.title.contains(['\n', '\r'])
            || self.objective.contains('\r')
            || self.objective.ends_with('\n')
            || self.title.len() + self.objective.len() > MAX_BRIEF_BYTES
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Loop brief is not valid",
            ));
        }
        Ok(())
    }
}

pub(crate) fn render_brief(brief: &LoopBrief) -> io::Result<String> {
    brief.validate()?;
    Ok(format!(
        "{MARKER}\n# {}\n\n## Objective\n\n{}\n",
        brief.title, brief.objective
    ))
}

pub(crate) fn write_brief(root: &Path, slug: &str, brief: &LoopBrief) -> io::Result<()> {
    let directory = loop_dir(root, slug, true)?;
    write_brief_in_dir(&directory, brief)
}

pub(crate) fn write_brief_in_dir(directory: &Path, brief: &LoopBrief) -> io::Result<()> {
    let path = directory.join("brief.md");
    refuse_link(&path)?;
    replace_file_atomic(&path, render_brief(brief)?.as_bytes())
}

pub(crate) fn read_brief(root: &Path, slug: &str) -> io::Result<LoopBrief> {
    let directory = loop_dir(root, slug, false)?;
    read_brief_in_dir(&directory)
}

pub(crate) fn read_brief_in_dir(directory: &Path) -> io::Result<LoopBrief> {
    let path = directory.join("brief.md");
    refuse_link(&path)?;
    let bytes = read_bounded(&path, MAX_BRIEF_BYTES as u64)?;
    let body = std::str::from_utf8(&bytes)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "Loop brief is not UTF-8"))?;
    parse_brief(body)
}

fn parse_brief(body: &str) -> io::Result<LoopBrief> {
    let body = body.strip_prefix(&format!("{MARKER}\n# ")).ok_or_else(|| {
        io::Error::new(io::ErrorKind::InvalidData, "Loop brief marker is missing")
    })?;
    let (title, objective) = body.split_once("\n\n## Objective\n\n").ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            "Loop brief has an invalid format",
        )
    })?;
    let brief = LoopBrief {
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
            "Loop brief is a symbolic link",
        )),
        Ok(_) | Err(_) => Ok(()),
    }
}
