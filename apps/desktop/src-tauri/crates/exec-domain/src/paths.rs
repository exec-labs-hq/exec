//! Typed, host-neutral ownership boundaries for Exec-managed paths.

use std::path::{Path, PathBuf};

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VisibleRoots {
    pub root: PathBuf,
    pub repositories: PathBuf,
    pub worktrees: PathBuf,
    /// Unsaved canvases, grouped by repository and worktree. Outside every git checkout.
    pub drafts: PathBuf,
    pub memory: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrivateRoots {
    pub root: PathBuf,
    pub models: PathBuf,
    pub conversations: PathBuf,
    /// Where the retired multi-reviewer system kept its copies. Nothing
    /// writes here any more; boot reconciliation deletes what is left.
    pub retired_review_cache: PathBuf,
    pub archived: PathBuf,
    pub backups: PathBuf,
    pub diagnostics: PathBuf,
    pub work_scopes: PathBuf,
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
            drafts: root.join("drafts"),
            memory: root.join("memory"),
            root,
        }
    }
}

impl PrivateRoots {
    pub fn from_app_data(app_data: &Path) -> Self {
        Self {
            models: app_data.join("models"),
            conversations: app_data.join("conversations"),
            retired_review_cache: app_data.join("cache").join("reviews"),
            archived: app_data.join("archived"),
            backups: app_data.join("backups"),
            diagnostics: app_data.join("diagnostics"),
            work_scopes: app_data.join("work_scopes"),
            root: app_data.to_path_buf(),
        }
    }

    pub fn all(&self) -> [&Path; 7] {
        [
            &self.root,
            &self.models,
            &self.conversations,
            &self.archived,
            &self.backups,
            &self.diagnostics,
            &self.work_scopes,
        ]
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

/// The worktree's drafts folder: `<root>/drafts/<repository>/<thread>`, outside
/// `<root>/worktrees/<repository>/<thread>` (see `allocate_worktree_path`). `None` for a path Exec did not
/// allocate, so a draft can never land beside an arbitrary folder.
///
/// An isolated child worktree `<root>/worktrees/.rsi/<run>/<worker>` has its
/// own drafts folder `<root>/drafts/.rsi/<run>/<worker>`, laid out the same way.
pub fn drafts_path_for_worktree(worktree: &Path) -> Option<PathBuf> {
    let repository = worktree.parent()?;
    let worktrees = repository.parent()?;
    if worktrees.file_name()? == RSI_DIR {
        let root = worktrees.parent()?;
        if root.file_name()? != "worktrees" {
            return None;
        }
        return Some(
            root.parent()?
                .join("drafts")
                .join(RSI_DIR)
                .join(repository.file_name()?)
                .join(worktree.file_name()?),
        );
    }
    if worktrees.file_name()? != "worktrees" {
        return None;
    }
    Some(
        worktrees
            .parent()?
            .join("drafts")
            .join(repository.file_name()?)
            .join(worktree.file_name()?),
    )
}

/// Where a personal chat's unsaved Canvas drafts live: `<app data>/work_drafts/<thread id>`, beside
/// (never inside) its managed folder `<app data>/work_scopes/<thread id>`. `None` for any other
/// path, so a draft can never land beside an arbitrary folder. Artifact drafts keep their
/// in-folder `.exec/.drafts` fallback and do not use this.
pub fn drafts_path_for_task_scope(scope: &Path) -> Option<PathBuf> {
    let scopes = scope.parent()?;
    if scopes.file_name()? != "work_scopes" {
        return None;
    }
    Some(
        scopes
            .parent()?
            .join("work_drafts")
            .join(scope.file_name()?),
    )
}

/// The folder under `worktrees` and `drafts` that holds every isolated child
/// worktree. It starts with a dot so it can never be a repository folder.
pub const RSI_DIR: &str = ".rsi";

/// Where an isolated child worktree lives: `<worktrees>/.rsi/<run>/<worker>`.
pub fn allocate_rsi_child_worktree_path(
    roots: &VisibleRoots,
    run_id: &str,
    worker_id: &str,
) -> PathBuf {
    rsi_run_dir(&roots.worktrees, run_id).join(safe_path_component(worker_id))
}

/// Every isolated child worktree of one Run, or its drafts when given `roots.drafts`.
pub fn rsi_run_dir(base: &Path, run_id: &str) -> PathBuf {
    base.join(RSI_DIR).join(safe_path_component(run_id))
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
    fn allocated_worktrees_have_separate_drafts_folders_beside_the_worktrees() {
        let roots = VisibleRoots::from_home(Path::new("/Users/example"));
        let worktree = allocate_worktree_path(&roots, "My App", "abc123", "thread-1");
        let expected = roots.drafts.join("My App-abc123/thread-1");
        assert_eq!(drafts_path_for_worktree(&worktree), Some(expected));
        let sibling = allocate_worktree_path(&roots, "My App", "abc123", "thread-2");
        assert_ne!(
            drafts_path_for_worktree(&sibling),
            drafts_path_for_worktree(&worktree)
        );
        assert_eq!(
            drafts_path_for_worktree(&sibling),
            Some(roots.drafts.join("My App-abc123/thread-2"))
        );
    }

    #[test]
    fn an_isolated_child_worktree_gets_a_matching_drafts_folder() {
        let roots = VisibleRoots::from_home(Path::new("/Users/example"));
        let child = allocate_rsi_child_worktree_path(&roots, "run_1", "worker/../x");
        assert_eq!(child, roots.worktrees.join(".rsi/run_1/worker-..-x"));
        assert_eq!(
            drafts_path_for_worktree(&child),
            Some(roots.drafts.join(".rsi/run_1/worker-..-x"))
        );
        assert_eq!(
            rsi_run_dir(&roots.drafts, "run_1"),
            roots.drafts.join(".rsi/run_1")
        );
        let stray = Path::new("/Users/example/elsewhere/.rsi/run_1/w");
        assert_eq!(drafts_path_for_worktree(stray), None);
    }

    #[test]
    fn a_path_exec_did_not_allocate_has_no_drafts_folder() {
        for path in [
            "/",
            "/Users/example",
            "/Users/example/project",
            "/tmp/a/b/c",
        ] {
            assert_eq!(drafts_path_for_worktree(Path::new(path)), None, "{path}");
        }
    }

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
        assert_eq!(roots.memory, Path::new("/Users/example/exec/memory"));
        let path = allocate_worktree_path(
            &roots,
            "Tune RPA",
            "714ef986-c978-4e70-86bd-93d10f459661",
            "wt-1",
        );
        assert!(path.to_string_lossy().contains("714ef986"));
    }
}
