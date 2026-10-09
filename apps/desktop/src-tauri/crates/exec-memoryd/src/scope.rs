//! Project identity from origin; checkout paths remain separate write roots.

#[path = "scope_config.rs"]
mod config;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

pub fn is_opaque_project_scope(id: &str) -> bool {
    id.strip_prefix("proj_").is_some_and(|suffix| {
        !suffix.is_empty() && suffix.len() <= 64 && suffix.chars().all(|c| c.is_ascii_hexdigit())
    })
}

pub fn hash_root_to_scope(root: &Path) -> String {
    hash_identity(root.to_string_lossy().as_bytes())
}

fn hash_identity(bytes: &[u8]) -> String {
    let hash = format!("{:x}", Sha256::digest(bytes));
    format!("proj_{}", &hash[..16])
}

/// Actual top level, including a linked worktree rather than its primary clone.
pub fn checkout_root_for_path(path: &Path) -> Option<PathBuf> {
    let canonical = path.canonicalize().ok()?;
    let start = if canonical.is_file() {
        canonical.parent()?
    } else {
        &canonical
    };
    start
        .ancestors()
        .find(|root| {
            let git = root.join(".git");
            git.is_dir() || git.is_file()
        })
        .map(Path::to_path_buf)
}

fn common_git_dir(checkout: &Path) -> Option<PathBuf> {
    let marker = checkout.join(".git");
    if marker.is_dir() {
        return marker.canonicalize().ok();
    }
    let content = bounded_text(&marker, 4096)?;
    let raw = Path::new(content.trim().strip_prefix("gitdir:")?.trim());
    let git = if raw.is_absolute() {
        raw.to_path_buf()
    } else {
        checkout.join(raw)
    };
    let git = git.canonicalize().ok()?;
    let common = git.join("commondir");
    if !common.exists() {
        return Some(git);
    }
    let value = bounded_text(&common, 4096)?;
    let raw = Path::new(value.trim());
    if raw.is_absolute() {
        raw.canonicalize().ok()
    } else {
        git.join(raw).canonicalize().ok()
    }
}

pub fn primary_repo_root_for_path(path: &Path) -> Option<PathBuf> {
    let checkout = checkout_root_for_path(path)?;
    let git = common_git_dir(&checkout)?;
    if git.file_name().is_some_and(|name| name == ".git") {
        git.parent().map(Path::to_path_buf)
    } else {
        Some(checkout)
    }
}

fn bounded_text(path: &Path, limit: u64) -> Option<String> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() > limit {
        return None;
    }
    fs::read_to_string(path).ok()
}

pub fn resolve_memory_scope(path_or_id: &str) -> Option<String> {
    let input = path_or_id.trim();
    if is_opaque_project_scope(input) {
        return Some(input.to_owned());
    }
    if input.is_empty() {
        return None;
    }
    let checkout = checkout_root_for_path(Path::new(input))?;
    let common = common_git_dir(&checkout)?;
    let origin = bounded_text(&common.join("config"), 262144)
        .and_then(|text| config::origin_url(&text))
        .and_then(|url| config::normalize_remote(&url));
    Some(match origin {
        Some(origin) => hash_identity(origin.as_bytes()),
        None => hash_root_to_scope(&primary_repo_root_for_path(&checkout)?),
    })
}

/// A registered root must still be a real checkout for this exact identity.
pub fn validated_checkout(project_id: &str, root: &Path) -> Option<PathBuf> {
    crate::notes::dir::Dir::open(root, false, false).ok()?;
    let actual = checkout_root_for_path(root)?;
    if actual != root.canonicalize().ok()? {
        return None;
    }
    if resolve_memory_scope(actual.to_str()?)?.as_str() != project_id {
        return None;
    }
    Some(actual)
}

#[cfg(test)]
#[path = "scope_tests.rs"]
mod tests;
