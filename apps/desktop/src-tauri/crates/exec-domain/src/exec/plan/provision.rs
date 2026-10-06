//! The committed plan folder of one Plan-mode chat: `.exec/plans/<KEY>-<slug>/`.
//!
//! SQLite owns which folder a chat uses: a name is chosen once, recorded in
//! `plan_sessions`, and reused from then on, so a renamed chat or another
//! person's plan with the same key never changes it. This module only projects
//! that name into a safe, agent-readable folder. The folder is committed with the
//! repository and outlives the disposable worktree that created it. It
//! deliberately does not restore the retired Plan product, its comments, or
//! review jobs.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use super::templates::{render, HeaderValues, PLAN_TEMPLATE};
use super::{parse_folder_name, MAX_SLUG_CHARS, MAX_SUMMARY_CHARS, MAX_TITLE_CHARS};
use crate::exec::{fsync_dir, resolve_exec_directory};

pub(crate) const PLAN_FILE: &str = "plan.md";
pub(crate) const REQUEST_FILE: &str = "request.md";
pub(crate) const MAX_PLANNING_FILE_BYTES: usize = 64 * 1024;

const REQUEST_MARKER: &str = "<!-- exec-planning-request:v1 -->";
const SLUG_WORDS: usize = 6;
const PLANS_ERROR: &str = "the plans directory is not inside the worktree";

/// Most `-<n>` suffixes tried before giving up on a free folder name.
const MAX_NAME_ATTEMPTS: usize = 99;

/// A folder name for a chat that has none yet: `<key>-<slug>`, or
/// `<key>-<slug>-2` and up when a folder of that name is already in this
/// checkout. An existing folder is never adopted, because it may be another
/// person's plan that happens to share this key.
pub(crate) fn new_folder_name(root: &Path, key: &str, title: &str) -> io::Result<String> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidInput, "plan folder name is not valid");
    let slug = folder_slug(title);
    for attempt in 1..=MAX_NAME_ATTEMPTS {
        let folder = if attempt == 1 {
            format!("{key}-{slug}")
        } else {
            let suffix = format!("-{attempt}");
            let base: String = slug.chars().take(MAX_SLUG_CHARS - suffix.len()).collect();
            format!("{key}-{}{suffix}", base.trim_end_matches('-'))
        };
        if parse_folder_name(&folder).ok() != Some(key) {
            return Err(invalid());
        }
        if !folder_exists(root, &folder)? {
            return Ok(folder);
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "no free plan folder name",
    ))
}

/// A request is document content, so it must have text and fit one file.
pub(crate) fn validate_request(request: &str) -> io::Result<()> {
    if request.trim().is_empty() || request.len() > MAX_PLANNING_FILE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "planning request is not valid",
        ));
    }
    Ok(())
}

/// Claim `folder` by creating it, so two chats that picked the same name cannot
/// both own it. `false` means something already holds the name.
pub(crate) fn create_exclusive(root: &Path, folder: &str) -> io::Result<bool> {
    folder_key(folder)?;
    let plans = resolve_exec_directory(root, &[".exec", "plans"], true, PLANS_ERROR)?;
    match fs::create_dir(plans.join(folder)) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(false),
        Err(error) => Err(error),
    }
}

/// Provision the chat's plan folder, or complete the one already there.
///
/// `plan.md` and `request.md` are each created once and never compared or
/// rewritten, which preserves everything the agent or a person wrote since.
pub(crate) fn provision(
    root: &Path,
    folder: &str,
    title: &str,
    request: &str,
) -> io::Result<PathBuf> {
    let key = folder_key(folder)?;
    validate_request(request)?;
    let directory = resolve_exec_directory(root, &[".exec", "plans", folder], true, PLANS_ERROR)?;
    write_if_absent(
        &directory.join(REQUEST_FILE),
        format!("{REQUEST_MARKER}\n# Planning request\n\n{request}\n").as_bytes(),
    )?;
    let plan = render(
        PLAN_TEMPLATE,
        &HeaderValues {
            id: key,
            kind: "feature",
            title: &bounded_line(title, MAX_TITLE_CHARS, "Plan"),
            summary: &bounded_line(request, MAX_SUMMARY_CHARS, "Plan request"),
            updated: &chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string(),
        },
    );
    write_if_absent(&directory.join(PLAN_FILE), plan.as_bytes())?;
    fsync_dir(&directory)?;
    Ok(directory)
}

/// The chat's plan folder when its two required files are safe regular
/// files. This lets a resumed planning session recover the same
/// native-authorized path without recreating anything.
pub(crate) fn existing(root: &Path, folder: &str) -> io::Result<Option<PathBuf>> {
    folder_key(folder)?;
    if !folder_exists(root, folder)? {
        return Ok(None);
    }
    let directory = resolve_exec_directory(root, &[".exec", "plans", folder], false, PLANS_ERROR)?;
    for name in [REQUEST_FILE, PLAN_FILE] {
        require_regular(&directory.join(name))?;
    }
    Ok(Some(directory))
}

fn folder_key(folder: &str) -> io::Result<&str> {
    parse_folder_name(folder)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error.code.as_str()))
}

/// Whether anything, even a link, already holds this name under `.exec/plans`.
fn folder_exists(root: &Path, folder: &str) -> io::Result<bool> {
    let plans = match resolve_exec_directory(root, &[".exec", "plans"], false, PLANS_ERROR) {
        Ok(plans) => plans,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error),
    };
    match fs::symlink_metadata(plans.join(folder)) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

/// Lowercase alphanumeric words from the title: the first six, joined by `-`,
/// at most 40 characters, never starting or ending with `-`.
pub(crate) fn folder_slug(title: &str) -> String {
    let lowered = title.to_ascii_lowercase();
    let words: Vec<&str> = lowered
        .split(|character: char| !character.is_ascii_alphanumeric())
        .filter(|word| !word.is_empty())
        .take(SLUG_WORDS)
        .collect();
    let mut slug = words.join("-");
    slug.truncate(MAX_SLUG_CHARS);
    let slug = slug.trim_matches('-');
    if slug.is_empty() {
        "plan".to_string()
    } else {
        slug.to_string()
    }
}

/// One line of at most `max` characters: whitespace collapsed, never empty.
fn bounded_line(text: &str, max: usize, fallback: &str) -> String {
    let line: String = text
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max)
        .collect();
    let line = line.trim_end();
    if line.is_empty() {
        fallback.to_string()
    } else {
        line.to_string()
    }
}

fn write_if_absent(path: &Path, bytes: &[u8]) -> io::Result<()> {
    match OpenOptions::new().write(true).create_new(true).open(path) {
        Ok(mut file) => {
            file.write_all(bytes)?;
            file.sync_all()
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
            "plan folder file is unsafe",
        )),
        Err(error) => Err(error),
    }
}
