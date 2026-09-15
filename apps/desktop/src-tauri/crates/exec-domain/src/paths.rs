//! Typed, host-neutral ownership boundaries for Exec-managed paths.

use std::path::{Path, PathBuf};

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VisibleRoots {
    pub root: PathBuf,
    pub repositories: PathBuf,
    pub worktrees: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrivateRoots {
    pub root: PathBuf,
    pub models: PathBuf,
    pub conversations: PathBuf,
    pub review_cache: PathBuf,
    pub archived: PathBuf,
    pub backups: PathBuf,
    pub diagnostics: PathBuf,
    pub work_scopes: PathBuf,
    pub loop_reports: PathBuf,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryDefaults {
    pub repositories_root: String,
}

impl VisibleRoots {
    pub fn from_home(home: &Path) -> Self {
        let root = home.join("exec");
        Self {
            repositories: root.join("repositories"),
            worktrees: root.join("worktrees"),
            root,
        }
    }
}

impl PrivateRoots {
    pub fn from_app_data(app_data: &Path) -> Self {
        Self {
            models: app_data.join("models"),
            conversations: app_data.join("conversations"),
            review_cache: app_data.join("cache").join("reviews"),
            archived: app_data.join("archived"),
            backups: app_data.join("backups"),
            diagnostics: app_data.join("diagnostics"),
            work_scopes: app_data.join("work_scopes"),
            loop_reports: app_data.join("loops").join("reports"),
            root: app_data.to_path_buf(),
        }
    }

    pub fn all(&self) -> [&Path; 9] {
        [
            &self.root,
            &self.models,
            &self.conversations,
            &self.review_cache,
            &self.archived,
            &self.backups,
            &self.diagnostics,
            &self.work_scopes,
            &self.loop_reports,
        ]
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReviewBatchPaths {
    pub root: PathBuf,
    pub indexes: PathBuf,
}

impl ReviewBatchPaths {
    pub fn run(&self, run_id: &str) -> PathBuf {
        self.root.join("runs").join(safe_path_component(run_id))
    }
}

pub fn allocate_review_batch_paths(roots: &PrivateRoots, batch_id: &str) -> ReviewBatchPaths {
    let root = roots.review_cache.join(safe_path_component(batch_id));
    ReviewBatchPaths {
        indexes: root.join("index"),
        root,
    }
}

pub fn allocate_worktree_path(
    roots: &VisibleRoots,
    repository_name: &str,
    repository_id: &str,
    thread_id: &str,
) -> PathBuf {
    roots
        .worktrees
        .join(repository_directory_name(repository_name, repository_id))
        .join(safe_path_component(thread_id))
}

pub fn allocate_archive_receipt_path(
    roots: &PrivateRoots,
    repository_name: &str,
    repository_id: &str,
    thread_id: &str,
) -> PathBuf {
    roots
        .archived
        .join(repository_directory_name(repository_name, repository_id))
        .join(format!("{}.json", safe_path_component(thread_id)))
}

pub fn safe_path_component(value: &str) -> String {
    let value = value.trim();
    if value.is_empty() || value == "." || value == ".." {
        return "item".into();
    }
    value.replace(['/', '\\'], "-")
}

fn repository_directory_name(repository_name: &str, repository_id: &str) -> String {
    let name = repository_name.trim();
    let slug = if name.is_empty() || name == "." || name == ".." {
        "repository".to_string()
    } else {
        name.replace(['/', '\\'], "-")
    };
    let id: String = repository_id
        .chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .take(8)
        .collect();
    format!("{slug}-{}", if id.is_empty() { "unknown" } else { &id })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_roots_never_resolve_below_the_visible_root() {
        let visible = VisibleRoots::from_home(Path::new("/Users/example"));
        let private = PrivateRoots::from_app_data(Path::new(
            "/Users/example/Library/Application Support/com.exec.desktop",
        ));
        for path in private.all() {
            assert!(!path.starts_with(&visible.root));
        }
    }

    #[test]
    fn repository_directories_include_stable_identity() {
        let roots = VisibleRoots::from_home(Path::new("/Users/example"));
        let path = allocate_worktree_path(
            &roots,
            "Tune RPA",
            "714ef986-c978-4e70-86bd-93d10f459661",
            "wt-1",
        );
        assert!(path.to_string_lossy().contains("714ef986"));
    }

    #[test]
    fn review_batches_stay_inside_private_cache() {
        let roots = PrivateRoots::from_app_data(Path::new("/private/app-data"));
        for hostile in ["../escape", "/absolute", "..", "a/b"] {
            let paths = allocate_review_batch_paths(&roots, hostile);
            assert!(paths.root.starts_with(&roots.review_cache));
            assert!(paths.indexes.starts_with(&paths.root));
            assert!(paths.run(hostile).starts_with(&paths.root));
        }
    }
}
