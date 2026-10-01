//! Canonical repository scope resolver.
//!
//! Maps a repository path, worktree path, child directory, or existing scope ID
//! to a stable, opaque `memory_scope_id` (`proj_<sha256(canonical_root)[..16]>`).
//! Resolves primary repositories and worktrees to the same canonical scope.
//! Returns `None` for paths outside recognized git repositories.

use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

/// Check if a string is already a valid opaque project scope ID.
pub fn is_opaque_project_scope(id: &str) -> bool {
    if !id.starts_with("proj_") {
        return false;
    }
    let suffix = &id[5..];
    !suffix.is_empty() && suffix.len() <= 64 && suffix.chars().all(|c| c.is_ascii_hexdigit())
}

/// Computes an opaque project scope ID for a canonical root path.
pub fn hash_root_to_scope(canonical_root: &Path) -> String {
    let mut hasher = Sha256::new();
    hasher.update(canonical_root.to_string_lossy().as_bytes());
    let hex = format!("{:x}", hasher.finalize());
    format!("proj_{}", &hex[..16])
}

/// Finds the canonical primary git repository root for any path inside a repository or worktree.
/// Returns `None` if the path does not belong to a git repository.
pub fn primary_repo_root_for_path(path: &Path) -> Option<PathBuf> {
    let canonical = path.canonicalize().ok()?;
    let start_dir = if canonical.is_file() {
        canonical.parent()?
    } else {
        &canonical
    };

    let mut current = Some(start_dir);
    while let Some(dir) = current {
        let git_target = dir.join(".git");
        if git_target.is_dir() {
            // Standard primary git repository root
            return dir.canonicalize().ok();
        }
        if git_target.is_file() {
            // Linked worktree or submodule
            if let Some(root) = resolve_worktree_root(dir, &git_target) {
                return Some(root);
            }
        }
        current = dir.parent();
    }

    None
}

/// Resolves the primary repository root from a `.git` worktree file (`gitdir: ...`).
fn resolve_worktree_root(worktree_dir: &Path, git_file: &Path) -> Option<PathBuf> {
    let content = fs::read_to_string(git_file).ok()?;
    for line in content.lines() {
        let trimmed = line.trim();
        if let Some(gitdir_raw) = trimmed.strip_prefix("gitdir:") {
            let gitdir_str = gitdir_raw.trim();
            let raw_path = Path::new(gitdir_str);
            let gitdir = if raw_path.is_absolute() {
                raw_path.to_path_buf()
            } else {
                worktree_dir.join(raw_path)
            };
            let canonical_gitdir = gitdir.canonicalize().unwrap_or(gitdir);

            // In git worktrees, `<gitdir>/commondir` points back to the common `.git` dir.
            let commondir_file = canonical_gitdir.join("commondir");
            if commondir_file.is_file() {
                if let Ok(cd_content) = fs::read_to_string(&commondir_file) {
                    let cd_str = cd_content.trim();
                    let cd_raw = Path::new(cd_str);
                    let common_git = if cd_raw.is_absolute() {
                        cd_raw.to_path_buf()
                    } else {
                        canonical_gitdir.join(cd_raw)
                    };
                    let canonical_common = common_git.canonicalize().unwrap_or(common_git);
                    if let Some(parent) = canonical_common.parent() {
                        return parent.canonicalize().ok();
                    }
                }
            }

            // Fallback for submodule or worktree without commondir
            if let Some(parent) = canonical_gitdir.parent() {
                if parent.file_name().and_then(|n| n.to_str()) == Some(".git") {
                    if let Some(grandparent) = parent.parent() {
                        return grandparent.canonicalize().ok();
                    }
                }
                return parent.canonicalize().ok();
            }
        }
    }
    None
}

/// Resolves any path, worktree, or existing scope ID to a canonical opaque scope ID.
///
/// If input is already an opaque `proj_<hash>`, returns `Some(input)`.
/// If input is a recognized git repository path or worktree, returns `Some(proj_<hash>)`.
/// If input is outside a git repository or empty, returns `None`.
pub fn resolve_memory_scope(path_or_id: &str) -> Option<String> {
    let trimmed = path_or_id.trim();
    if trimmed.is_empty() {
        return None;
    }

    if is_opaque_project_scope(trimmed) {
        return Some(trimmed.to_string());
    }

    let path = Path::new(trimmed);
    let root = primary_repo_root_for_path(path)?;
    Some(hash_root_to_scope(&root))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn test_is_opaque_project_scope() {
        assert!(is_opaque_project_scope("proj_12345678abcdef01"));
        assert!(is_opaque_project_scope("proj_abcd1234"));
        assert!(!is_opaque_project_scope("/Users/me/code"));
        assert!(!is_opaque_project_scope("proj_"));
        assert!(!is_opaque_project_scope(""));
        assert!(!is_opaque_project_scope("proj_xyz_invalid"));
    }

    #[test]
    fn test_non_git_path_resolves_to_none() {
        let tmp = tempdir().unwrap();
        assert_eq!(resolve_memory_scope(tmp.path().to_str().unwrap()), None);
    }

    #[test]
    fn test_primary_repo_and_worktrees_resolve_to_same_scope() {
        let tmp = tempdir().unwrap();
        let main_repo = tmp.path().join("main-repo");
        let git_dir = main_repo.join(".git");
        fs::create_dir_all(&git_dir).unwrap();

        let wt1 = tmp.path().join("worktree-feature-1");
        let wt2 = tmp.path().join("worktree-feature-2");
        fs::create_dir_all(&wt1).unwrap();
        fs::create_dir_all(&wt2).unwrap();

        // Create git worktrees metadata in main-repo
        let wt1_meta = git_dir.join("worktrees").join("wt1");
        let wt2_meta = git_dir.join("worktrees").join("wt2");
        fs::create_dir_all(&wt1_meta).unwrap();
        fs::create_dir_all(&wt2_meta).unwrap();

        fs::write(wt1_meta.join("commondir"), "../..\n").unwrap();
        fs::write(wt2_meta.join("commondir"), "../..\n").unwrap();

        // Worktree .git files
        fs::write(
            wt1.join(".git"),
            format!("gitdir: {}\n", wt1_meta.to_str().unwrap()),
        )
        .unwrap();
        fs::write(
            wt2.join(".git"),
            format!("gitdir: {}\n", wt2_meta.to_str().unwrap()),
        )
        .unwrap();

        let scope_main = resolve_memory_scope(main_repo.to_str().unwrap()).unwrap();
        let scope_wt1 = resolve_memory_scope(wt1.to_str().unwrap()).unwrap();
        let scope_wt2 = resolve_memory_scope(wt2.to_str().unwrap()).unwrap();

        assert!(scope_main.starts_with("proj_"));
        assert_eq!(
            scope_main, scope_wt1,
            "Worktree 1 must match main repo scope"
        );
        assert_eq!(
            scope_main, scope_wt2,
            "Worktree 2 must match main repo scope"
        );

        // Subdirectory in worktree also resolves to same scope
        let sub_dir = wt1.join("src").join("components");
        fs::create_dir_all(&sub_dir).unwrap();
        let scope_sub = resolve_memory_scope(sub_dir.to_str().unwrap()).unwrap();
        assert_eq!(
            scope_main, scope_sub,
            "Subdirectory must match main repo scope"
        );
    }
}
