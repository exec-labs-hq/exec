//! Checked artifact folders.
//!
//! Mirrors the Canvas storage contract:
//! - Saved content lives in `<worktree>/artifacts/<slug>/` (HTML, JS, CSS, JSON, assets, `artifact.json`).
//! - Saved wiring lives in `<worktree>/.exec/artifacts/<slug>/` (`versions.json`, `versions/vN/`, `local/`).
//! - Unsaved drafts live in `<drafts_for_worktree>/artifacts/<slug>/` and `<drafts_for_worktree>/.exec/artifacts/<slug>/`.
use std::io::Write;
use std::path::{Component, Path, PathBuf};

use exec_domain::reliability::ServiceError;

use crate::studio::file_io;

#[path = "durability.rs"]
pub(super) mod durability;

pub(crate) use super::names::{slug, slug_from_title, title, validate_rel_path};

/// Largest single artifact file.
pub(crate) const MAX_FILE_BYTES: usize = 2 * 1024 * 1024;
/// Largest total size of one artifact version. Every version is a full copy, so this
/// also bounds history growth together with `MAX_VERSIONS`.
pub(crate) const MAX_ARTIFACT_BYTES: usize = 5 * 1024 * 1024;
/// Most files in one artifact.
pub(crate) const MAX_FILES: usize = 64;
/// Versions kept per artifact; the oldest are pruned when a new one is committed.
pub(crate) const MAX_VERSIONS: usize = 50;

/// Visible worktree folder holding saved artifact source files.
pub(crate) const CONTENT_DIR: &str = "artifacts";
/// Private `.exec/` subfolder holding version snapshots, KV state, and local session files.
pub(crate) const WIRING_DIR: &str = "artifacts";
/// `.exec/.gitignore` rules keeping machine-local state and staging directories out of git.
const WIRING_IGNORE_RULES: [&str; 2] = ["artifacts/*/local/", "artifacts/.*/"];

#[derive(Clone, Debug)]
pub(crate) struct ArtifactGrant {
    pub(crate) thread_id: String,
    pub(crate) worktree: PathBuf,
    pub(crate) roots: Vec<String>,
    /// View only: an archived personal chat. Every mutating operation refuses such a grant.
    pub(crate) read_only: bool,
}

impl ArtifactGrant {
    /// The one denial every mutating operation starts with, so a queued callback cannot write.
    pub(crate) fn require_writable(&self) -> Result<(), ServiceError> {
        if self.read_only {
            return Err(ServiceError::new(
                "read_only",
                "This chat is archived. Restore it to make changes.",
                false,
            ));
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Root {
    Saved,
    Drafts,
}

impl Root {
    pub(crate) fn from_draft_flag(draft: Option<bool>) -> Self {
        if draft == Some(true) {
            Self::Drafts
        } else {
            Self::Saved
        }
    }

    pub(crate) fn is_draft(self) -> bool {
        matches!(self, Self::Drafts)
    }
}

/// `file_io` is shared with Canvas and words its errors for canvases; artifacts speak for themselves.
fn neutral(error: ServiceError) -> ServiceError {
    if error.code == "too_large" {
        return ServiceError::new("too_large", "This artifact file is too large.", false);
    }
    ServiceError::new(
        "invalid_arguments",
        "This artifact file is unavailable.",
        false,
    )
}

/// Checked, no-follow directory resolution (see `file_io::directory`).
pub(crate) fn directory(path: &Path, create: bool) -> Result<PathBuf, ServiceError> {
    let parents: Vec<_> = if create {
        path.ancestors()
            .take_while(|path| !path.exists())
            .filter_map(Path::parent)
            .map(Path::to_path_buf)
            .collect()
    } else {
        Vec::new()
    };
    let checked = file_io::directory(path, create).map_err(neutral)?;
    for parent in parents.iter().rev() {
        durability::sync_directory(parent);
    }
    Ok(checked)
}

/// Checked, bounded, no-follow file read (see `file_io::read`).
pub(crate) fn read_bytes(root: &Path, name: &Path, limit: usize) -> Result<Vec<u8>, ServiceError> {
    file_io::read(root, name, limit).map_err(neutral)
}

pub(crate) fn invalid(message: &str) -> ServiceError {
    ServiceError::new("invalid_arguments", message, false)
}

pub(crate) fn unavailable() -> ServiceError {
    ServiceError::new(
        "unavailable",
        "This artifact is unavailable right now.",
        true,
    )
}

pub(crate) fn not_found() -> ServiceError {
    ServiceError::new("not_found", "This artifact could not be found.", false)
}

/// The content folder of an existing artifact, or `not_found`.
pub(crate) fn content_dir(
    grant: &ArtifactGrant,
    root: Root,
    folder: &str,
) -> Result<PathBuf, ServiceError> {
    slug(folder)?;
    let parent = content_root(grant, root, false).map_err(|_| not_found())?;
    directory(&parent.join(folder), false).map_err(|_| not_found())
}

pub(crate) fn dir_label(root: Root, slug_name: &str) -> String {
    match root {
        Root::Saved => format!("{CONTENT_DIR}/{slug_name}"),
        Root::Drafts => format!("drafts/{slug_name}"),
    }
}

pub(crate) fn base_dir(grant: &ArtifactGrant, root: Root) -> Result<PathBuf, ServiceError> {
    match root {
        Root::Saved => Ok(grant.worktree.clone()),
        Root::Drafts => exec_domain::paths::drafts_path_for_worktree(&grant.worktree)
            .or_else(|| Some(grant.worktree.join(".exec").join(".drafts")))
            .ok_or_else(unavailable),
    }
}

pub(crate) fn content_root(
    grant: &ArtifactGrant,
    root: Root,
    create: bool,
) -> Result<PathBuf, ServiceError> {
    exec_domain::fs::ensure_registered_path(&grant.worktree, &grant.roots)
        .map_err(|_| unavailable())?;
    if create && root == Root::Drafts {
        exec_domain::exec::ensure_ignore_rule(&grant.worktree, ".drafts/")
            .map_err(|_| unavailable())?;
    }
    let path = base_dir(grant, root)?.join(CONTENT_DIR);
    directory(&path, create)
}

pub(crate) fn wiring_root(
    grant: &ArtifactGrant,
    root: Root,
    folder: &str,
    create: bool,
) -> Result<PathBuf, ServiceError> {
    slug(folder)?;
    exec_domain::fs::ensure_registered_path(&grant.worktree, &grant.roots)
        .map_err(|_| unavailable())?;
    let path = base_dir(grant, root)?
        .join(".exec")
        .join(WIRING_DIR)
        .join(folder);
    let dir = directory(&path, create)?;
    if create {
        directory(&dir.join("versions"), true)?;
        directory(&dir.join("local"), true)?;
        if root == Root::Saved {
            for rule in WIRING_IGNORE_RULES {
                exec_domain::exec::ensure_ignore_rule(&grant.worktree, rule)
                    .map_err(|_| unavailable())?;
            }
        }
    }
    Ok(dir)
}

pub(crate) fn next_available_slug(
    grant: &ArtifactGrant,
    root: Root,
    raw_title: &str,
) -> Result<String, ServiceError> {
    let base = slug_from_title(raw_title)?;
    let content = content_root(grant, root, true)?;
    let wiring_parent = directory(&base_dir(grant, root)?.join(".exec").join(WIRING_DIR), true)?;
    for index in 1..=10_000_u32 {
        let candidate = if index == 1 {
            base.clone()
        } else {
            format!("{base}-{index}")
        };
        if !content.join(&candidate).exists() && !wiring_parent.join(&candidate).exists() {
            return Ok(candidate);
        }
    }
    Err(unavailable())
}

/// Writes a relative file inside a checked root directory, creating parent subdirectories safely.
pub(crate) fn write_checked_file(
    root: &Path,
    rel: &Path,
    bytes: &[u8],
) -> Result<(), ServiceError> {
    crate::mcp_effect::check()?;
    directory(root, false)?;
    let mut parent = root.to_path_buf();
    if let Some(rel_parent) = rel.parent() {
        for component in rel_parent.components() {
            let Component::Normal(name) = component else {
                return Err(invalid("Invalid directory component."));
            };
            parent.push(name);
            directory(&parent, true)?;
        }
    }
    let file_name = rel
        .file_name()
        .ok_or_else(|| invalid("Missing file name."))?;
    let target = parent.join(file_name);
    let temp_name = format!(
        ".tmp-{}-{}",
        file_name.to_string_lossy(),
        uuid::Uuid::new_v4()
    );
    let temp_path = parent.join(&temp_name);
    let written = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp_path)
        .and_then(|mut file| {
            file.write_all(bytes)?;
            // Durable before the rename publishes it: a crash must leave the old or the new
            // file, never an empty one.
            file.sync_all()
        })
        .and_then(|()| std::fs::rename(&temp_path, &target));
    if written.is_ok() {
        durability::sync_directory(&parent);
    }
    written.map_err(|_| {
        let _ = std::fs::remove_file(&temp_path);
        unavailable()
    })
}

/// Removes a relative file inside a checked root. A file that is already gone is not an error.
pub(crate) fn remove_checked_file(root: &Path, rel: &Path) -> Result<(), ServiceError> {
    crate::mcp_effect::check()?;
    let path = file_io::relative(root, rel).map_err(neutral)?;
    match std::fs::remove_file(&path) {
        Ok(()) => {
            durability::sync_directory(path.parent().ok_or_else(unavailable)?);
            Ok(())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(unavailable()),
    }
}
