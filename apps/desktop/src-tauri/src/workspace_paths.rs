//! Paths owned by Exec for durable, user-visible thread worktrees.
//!
//! Repositories remain where the user created or selected them.
//! Exec owns only the common worktree root below the platform user's home.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::reliability::ServiceError;
use crate::store::Repository;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExecWorkspaceRoots {
    pub root: PathBuf,
    pub repositories: PathBuf,
    pub worktrees: PathBuf,
    pub archived: PathBuf,
    /// Content-addressed immutable payloads too large for a SQLite row
    /// (patches, tool output, snapshots). Private Exec data: never inside a
    /// repository worktree, never added to a Git index.
    pub artifacts: PathBuf,
    /// Explicit, quiesced database + artifact backup bundles. Never live
    /// database files -- copying a `.db` without its WAL is how backups rot.
    pub backups: PathBuf,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryDefaults {
    pub repositories_root: String,
}

impl ExecWorkspaceRoots {
    pub fn from_home(home: &Path) -> Self {
        let root = home.join("exec");
        Self {
            repositories: root.join("repositories"),
            worktrees: root.join("worktrees"),
            archived: root.join("archived"),
            artifacts: root.join("artifacts"),
            backups: root.join("backups"),
            root,
        }
    }
}

pub fn roots(app: &AppHandle) -> Result<ExecWorkspaceRoots, ServiceError> {
    let home = app.path().home_dir().map_err(|_| {
        ServiceError::new(
            "workspace_root_unavailable",
            "Exec could not find your home folder.",
            true,
        )
    })?;
    Ok(ExecWorkspaceRoots::from_home(&home))
}

#[tauri::command(rename_all = "snake_case")]
pub fn get_repository_defaults(app: AppHandle) -> Result<RepositoryDefaults, ServiceError> {
    let roots = roots(&app)?;
    Ok(RepositoryDefaults {
        repositories_root: roots.repositories.to_string_lossy().into_owned(),
    })
}

pub fn allocate_worktree_path(
    roots: &ExecWorkspaceRoots,
    repository: &Repository,
    thread_id: &str,
) -> PathBuf {
    // Group worktrees under the repository's human-facing name.
    // Do not leak database identifiers or a placeholder title into the path.
    let repository_dir = repository_directory_name(&repository.name);
    roots.worktrees.join(repository_dir).join(thread_id)
}

pub fn allocate_archive_receipt_path(
    roots: &ExecWorkspaceRoots,
    repository: &Repository,
    thread_id: &str,
) -> PathBuf {
    let repository_dir = repository_directory_name(&repository.name);
    roots
        .archived
        .join(repository_dir)
        .join(format!("{}.json", safe_path_component(thread_id)))
}

fn repository_directory_name(name: &str) -> String {
    let name = name.trim();
    if name.is_empty() || name == "." || name == ".." {
        return "repository".into();
    }
    name.replace(['/', '\\'], "-")
}

fn safe_path_component(value: &str) -> String {
    let value = value.trim();
    if value.is_empty() || value == "." || value == ".." {
        return "item".into();
    }
    value.replace(['/', '\\'], "-")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repository() -> Repository {
        Repository {
            id: "714ef986-c978-4e70-86bd-93d10f459661".into(),
            name: "Tune RPA".into(),
            path: "/tmp/tune-rpa".into(),
            base_branch: "main".into(),
            origin: "local".into(),
            remote_url: None,
            color: None,
            avatar_url: None,
            created_at: 0,
            updated_at: 0,
        }
    }

    #[test]
    fn workspace_roots_are_under_the_platform_home() {
        let roots = ExecWorkspaceRoots::from_home(Path::new("/Users/example"));
        assert_eq!(roots.root, PathBuf::from("/Users/example/exec"));
        assert_eq!(
            roots.repositories,
            PathBuf::from("/Users/example/exec/repositories")
        );
        assert_eq!(
            roots.worktrees,
            PathBuf::from("/Users/example/exec/worktrees")
        );
        assert_eq!(
            roots.archived,
            PathBuf::from("/Users/example/exec/archived")
        );
        assert_eq!(
            roots.artifacts,
            PathBuf::from("/Users/example/exec/artifacts")
        );
        assert_eq!(roots.backups, PathBuf::from("/Users/example/exec/backups"));
    }

    /// Artifacts and backups are Exec-private. A path that resolved inside a
    /// user's repository or worktree would leak product data into their Git
    /// history.
    #[test]
    fn artifact_and_backup_roots_never_sit_inside_a_repository_or_worktree() {
        let roots = ExecWorkspaceRoots::from_home(Path::new("/Users/example"));
        for private_root in [&roots.artifacts, &roots.backups] {
            assert!(!private_root.starts_with(&roots.repositories));
            assert!(!private_root.starts_with(&roots.worktrees));
            assert!(private_root.starts_with(&roots.root));
        }
    }

    #[test]
    fn worktree_paths_use_the_repository_name_and_thread_tag_only() {
        let roots = ExecWorkspaceRoots::from_home(Path::new("/Users/example"));
        let path = allocate_worktree_path(&roots, &repository(), "wt-akga0");
        assert_eq!(
            path,
            PathBuf::from("/Users/example/exec/worktrees/Tune RPA/wt-akga0")
        );
        assert!(!path.to_string_lossy().contains("--"));
        assert!(!path.to_string_lossy().contains("Untitled"));
    }

    #[test]
    fn repository_directory_name_blocks_path_separators() {
        assert_eq!(repository_directory_name("exec/tools"), "exec-tools");
        assert_eq!(repository_directory_name(".."), "repository");
    }

    #[test]
    fn archive_receipts_use_small_json_files_under_archived_root() {
        let roots = ExecWorkspaceRoots::from_home(Path::new("/Users/example"));
        let path = allocate_archive_receipt_path(&roots, &repository(), "wt/akga0");
        assert_eq!(
            path,
            PathBuf::from("/Users/example/exec/archived/Tune RPA/wt-akga0.json")
        );
    }
}
