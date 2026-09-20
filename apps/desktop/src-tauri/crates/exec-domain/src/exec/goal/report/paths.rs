use std::path::{Path, PathBuf};

use super::safe_fs;

/// Where one Goal Run report lives, relative to the repository root.
pub fn relative_path(goal_slug: &str, run_id: &str) -> String {
    format!(
        "{}{}/runs/{}/report.md",
        super::EXEC_REPORT_PREFIX,
        crate::exec::goal::layout::safe_component(goal_slug),
        crate::exec::goal::layout::safe_component(run_id),
    )
}

/// Resolve a repository-relative report path lexically.
///
/// Filesystem callers must use [`super::write`] or [`super::read`], which walk
/// descriptor-relative and refuse symbolic links at every component.
#[cfg_attr(not(test), allow(dead_code))]
pub fn absolute_path(root: &Path, relative: &str) -> Option<PathBuf> {
    let mut path = root.to_path_buf();
    for component in split_components(relative)? {
        path.push(component);
    }
    Some(path)
}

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
    (!components.is_empty()).then_some(components)
}

pub fn refuse(message: &'static str) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidInput, message)
}

/// Walk to the target directory while retaining every open directory handle.
pub fn descend(root: &Path, components: &[&str], create: bool) -> std::io::Result<safe_fs::Dir> {
    let mut directory = safe_fs::Dir::open(root)?;
    for component in components {
        directory = directory.child(component, create)?;
    }
    Ok(directory)
}
