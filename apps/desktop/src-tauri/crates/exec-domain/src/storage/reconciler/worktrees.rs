use std::collections::HashSet;
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::Arc;

use crate::paths::VisibleRoots;
use crate::store::Store;

use super::roots::remove_empty_children;
use super::worktree_lifecycle::{move_worktree, remove_worktree};

pub(super) async fn migrate_worktree_paths(
    store: Arc<Store>,
    visible: VisibleRoots,
) -> Result<(), String> {
    let query_store = store.clone();
    let rows = tokio::task::spawn_blocking(move || query_store.managed_worktree_paths())
        .await
        .map_err(|_| "worktree migration query stopped".to_string())??;
    for row in rows {
        let previous = PathBuf::from(&row.worktree_path);
        if row.retired {
            remove_worktree(&row.repository.path, &previous, &visible.worktrees).await?;
            let update_store = store.clone();
            let user_id = row.user_id.clone();
            let thread_id = row.thread_id.clone();
            let previous_text = row.worktree_path.clone();
            tokio::task::spawn_blocking(move || {
                update_store.retire_managed_worktree_path(&user_id, &thread_id, &previous_text)
            })
            .await
            .map_err(|_| "worktree retirement update stopped".to_string())??;
            continue;
        }
        let next = crate::paths::allocate_worktree_path(
            &visible,
            &row.repository.name,
            &row.repository.id,
            &row.thread_id,
        );
        if previous == next || !previous.exists() {
            continue;
        }
        if next.exists() {
            return Err("managed worktree destination already exists".into());
        }
        let parent = next
            .parent()
            .ok_or_else(|| "managed worktree destination has no parent".to_string())?;
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|error| error.to_string())?;
        move_worktree(&row.repository.path, &previous, &next).await?;

        let update_store = store.clone();
        let user_id = row.user_id.clone();
        let thread_id = row.thread_id.clone();
        let previous_text = row.worktree_path.clone();
        let next_text = next.to_string_lossy().into_owned();
        let update = tokio::task::spawn_blocking(move || {
            update_store.repoint_managed_worktree(&user_id, &thread_id, &previous_text, &next_text)
        })
        .await
        .map_err(|_| "worktree migration update stopped".to_string())?;
        if let Err(error) = update {
            let _ = move_worktree(&row.repository.path, &next, &previous).await;
            return Err(error);
        }
        if let Some(parent) = previous.parent() {
            let _ = std::fs::remove_dir(parent);
        }
    }
    cleanup_orphaned_worktrees(&store, &visible).await?;
    remove_empty_children(&visible.worktrees)?;
    Ok(())
}

async fn cleanup_orphaned_worktrees(store: &Store, visible: &VisibleRoots) -> Result<(), String> {
    let managed = store
        .managed_worktree_paths()?
        .into_iter()
        .map(|row| PathBuf::from(row.worktree_path))
        .collect::<HashSet<_>>();
    for repository in store.reconciliation_repository_paths()? {
        let listing =
            crate::operation::process::ProcessSpec::new("git", crate::operation::policy::WORKTREE)
                .args([
                    OsString::from("-C"),
                    OsString::from(&repository),
                    OsString::from("worktree"),
                    OsString::from("list"),
                    OsString::from("--porcelain"),
                ])
                .output_limit_bytes(256 * 1024);
        let output = crate::operation::process::run(listing, None)
            .await
            .map_err(|_| "git could not list managed worktrees".to_string())?;
        for candidate in parse_worktree_paths(&output.stdout) {
            if candidate.starts_with(&visible.worktrees) && !managed.contains(&candidate) {
                remove_worktree(&repository, &candidate, &visible.worktrees).await?;
            }
        }
    }
    Ok(())
}

pub(super) fn parse_worktree_paths(output: &str) -> Vec<PathBuf> {
    output
        .lines()
        .filter_map(|line| line.strip_prefix("worktree "))
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn porcelain_worktree_paths_ignore_every_other_git_field() {
        assert_eq!(
            parse_worktree_paths(
                "worktree /repo\nHEAD abc\nbranch refs/heads/main\n\nworktree /managed/wt-1\nHEAD def\ndetached\n"
            ),
            vec![PathBuf::from("/repo"), PathBuf::from("/managed/wt-1")]
        );
    }
}
