//! The Run report: what a person reads to find out what a Run did.
//!
//! In this release a Run prepares an isolated workspace and stops, so the report
//! says exactly that. It does not claim work was done, verified, reviewed, or
//! published, because a report is the one artifact a person will trust without
//! checking, and the first time it overstates is the last time it is useful.
//!
//! The file lives in the Run's worktree at `.exec/loops/<loop>/runs/<run>/report.md`
//! and is meant to be committed. That placement is doing three jobs at once: a
//! teammate gets the report with an ordinary pull instead of a separate
//! publishing mechanism, a later Run of the same Loop can read what the previous
//! one concluded, and a coding agent working in the repository finds it beside
//! the rest of `.exec` rather than somewhere only Exec knows about.
//!
//! Because the path is repository-relative it resolves without translation in
//! two places: the worktree that produced it, and any clone that has pulled the
//! commit.
//!
//! Writing is atomic and idempotent: the path comes from validated ids, the
//! timestamp was fixed on the Run row before any filesystem work, and a retry
//! therefore produces byte-identical content at the same path.

use std::path::{Path, PathBuf};

use super::safe_fs;

/// Where one Run's report lives, relative to the repository root.
///
/// Every component is a validated id, never user text: a Loop called `../../etc`
/// must not be able to address anything outside its own directory.
pub fn relative_path(loop_id: &str, run_id: &str) -> String {
    format!(
        "{}{}/runs/{}/report.md",
        super::EXEC_REPORT_PREFIX,
        safe_component(loop_id),
        safe_component(run_id)
    )
}

/// Reduce an identifier to something that cannot traverse or escape.
pub fn safe_component(value: &str) -> String {
    let cleaned: String = value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '-' || character == '_' {
                character
            } else {
                '-'
            }
        })
        .collect();
    // A dot cannot survive the mapping above, so `..` becomes `--` and no
    // component can ever mean "the parent directory".
    if cleaned.is_empty() {
        "item".to_string()
    } else {
        cleaned
    }
}

/// Resolve a repository-relative report path inside one root, refusing anything
/// that escapes it *lexically*.
///
/// The root is either the Run's own worktree or a teammate's clone. Both are
/// directories Exec was pointed at deliberately; neither is a place to follow a
/// `..` out of.
///
/// Lexical safety is not enough on its own. A repository is content somebody
/// else may have written, and `.exec` in it can be a symbolic link to anywhere
/// on the Mac. Every caller that actually touches the filesystem therefore goes
/// through [`write`] or [`read`], which walk the path one component at a time
/// and refuse to follow a link. This function stays for path arithmetic and for
/// tests, and is deliberately not a permission to open what it returns.
#[cfg_attr(not(test), allow(dead_code))]
pub fn absolute_path(root: &Path, relative: &str) -> Option<PathBuf> {
    let mut path = root.to_path_buf();
    for component in split_components(relative)? {
        path.push(component);
    }
    Some(path)
}

/// Break a repository-relative path into components, refusing anything that is
/// not a plain descent from the root.
pub fn split_components(relative: &str) -> Option<Vec<&str>> {
    if relative.starts_with('/') || relative.starts_with('\\') {
        return None;
    }
    let mut components = Vec::new();
    for component in relative.split('/') {
        if component.is_empty()
            || component == "."
            || component == ".."
            || component.contains('\\')
            || component.contains('\0')
        {
            return None;
        }
        components.push(component);
    }
    if components.is_empty() {
        return None;
    }
    Some(components)
}

pub fn refuse(message: &'static str) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidInput, message)
}

/// Walk to the directory the report lives in, holding each step open.
///
/// `create` is what separates writing from reading. Writing is allowed to create
/// the `.exec/loops/<loop>/runs/<run>` chain inside the Run's own worktree;
/// reading never creates anything, because a read that materializes directories
/// in somebody's repository is a write with a friendly name.
///
/// Each step returns a handle to the directory it opened, and the next step is
/// taken *from that handle*. Nothing below the root is ever resolved by path
/// again, which is what makes the walk immune to a component being swapped for
/// a link after it was checked. Checking a path and then re-opening it is two
/// different questions about two possibly different directories.
pub fn descend(root: &Path, components: &[&str], create: bool) -> std::io::Result<safe_fs::Dir> {
    let mut directory = safe_fs::Dir::open(root)?;
    for component in components {
        directory = directory.child(component, create)?;
    }
    Ok(directory)
}
