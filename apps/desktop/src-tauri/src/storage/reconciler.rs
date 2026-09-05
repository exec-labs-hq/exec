//! Bounded startup cleanup for paths Exec exclusively owns.

use std::collections::HashSet;
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::store::Store;
use crate::workspace_paths::{PrivateRoots, VisibleRoots};
use sha2::{Digest, Sha256};

const RECONCILE_BUDGET: Duration = Duration::from_secs(2);

pub(crate) fn spawn(store: Arc<Store>, visible: VisibleRoots, private: PrivateRoots) {
    tauri::async_runtime::spawn(async move {
        let reconcile_store = store.clone();
        let reconcile_visible = visible.clone();
        let reconcile_private = private.clone();
        if let Err(error) = tauri::async_runtime::spawn_blocking(move || {
            reconcile(&reconcile_store, &reconcile_visible, &reconcile_private)
        })
        .await
        .unwrap_or_else(|_| Err("storage reconciliation worker stopped".into()))
        {
            eprintln!("[storage] reconciliation deferred: {error}");
        }
        if let Err(error) = cleanup_legacy_plan_scopes(store.clone(), visible.clone()).await {
            eprintln!("[storage] legacy plan cleanup deferred: {error}");
        }
        if let Err(error) = migrate_worktree_paths(store, visible).await {
            eprintln!("[storage] worktree path migration deferred: {error}");
        }
    });
}

async fn migrate_worktree_paths(store: Arc<Store>, visible: VisibleRoots) -> Result<(), String> {
    let query_store = store.clone();
    let rows = tauri::async_runtime::spawn_blocking(move || query_store.managed_worktree_paths())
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
            tauri::async_runtime::spawn_blocking(move || {
                update_store.retire_managed_worktree_path(&user_id, &thread_id, &previous_text)
            })
            .await
            .map_err(|_| "worktree retirement update stopped".to_string())??;
            continue;
        }
        let next = crate::workspace_paths::allocate_worktree_path(
            &visible,
            &row.repository,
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
        let update = tauri::async_runtime::spawn_blocking(move || {
            update_store.repoint_managed_worktree(&user_id, &thread_id, &previous_text, &next_text)
        })
        .await
        .map_err(|_| "worktree migration update stopped".to_string())?;
        if let Err(error) = update {
            let _ = move_worktree(&row.repository.path, &next, &previous).await;
            return Err(error);
        }
        if let Some(parent) = previous.parent() {
            let _ = fs::remove_dir(parent);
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

fn parse_worktree_paths(output: &str) -> Vec<PathBuf> {
    output
        .lines()
        .filter_map(|line| line.strip_prefix("worktree "))
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .collect()
}

async fn cleanup_legacy_plan_scopes(
    store: Arc<Store>,
    visible: VisibleRoots,
) -> Result<(), String> {
    let query_store = store.clone();
    let scopes = tauri::async_runtime::spawn_blocking(move || query_store.legacy_plan_scopes())
        .await
        .map_err(|_| "legacy plan query stopped".to_string())??;
    let legacy_root = visible.root.join("plan-scopes");
    for scope in scopes {
        let candidate = PathBuf::from(&scope.worktree_path);
        if !candidate.starts_with(&legacy_root) || candidate == legacy_root {
            return Err("legacy plan scope escaped its managed root".into());
        }
        if candidate.exists() {
            let import_store = store.clone();
            let user_id = scope.user_id.clone();
            let plan_id = scope.plan_id.clone();
            let import_root = candidate.clone();
            tauri::async_runtime::spawn_blocking(move || {
                import_plan_draft(&import_store, &user_id, &plan_id, &import_root)
            })
            .await
            .map_err(|_| "legacy plan import stopped".to_string())??;
        }
        remove_worktree(&scope.repository_path, &candidate, &legacy_root).await?;
    }
    tauri::async_runtime::spawn_blocking(move || store.finish_legacy_plan_scope_cleanup())
        .await
        .map_err(|_| "legacy plan cleanup update stopped".to_string())??;
    remove_empty_children(&legacy_root)?;
    if legacy_root.exists() {
        fs::remove_dir(&legacy_root).map_err(|error| error.to_string())?;
    }
    Ok(())
}

async fn move_worktree(repository: &str, from: &Path, to: &Path) -> Result<(), String> {
    let spec =
        crate::operation::process::ProcessSpec::new("git", crate::operation::policy::WORKTREE)
            .args([
                "-C".into(),
                repository.into(),
                "worktree".into(),
                "move".into(),
                from.as_os_str().to_owned(),
                to.as_os_str().to_owned(),
            ])
            .output_limit_bytes(32 * 1024);
    crate::operation::process::run(spec, None)
        .await
        .map(|_| ())
        .map_err(|_| "git could not relocate a managed worktree".to_string())
}

async fn remove_worktree(
    repository: &str,
    candidate: &Path,
    managed_root: &Path,
) -> Result<(), String> {
    if !candidate.starts_with(managed_root) || candidate == managed_root {
        return Err("managed worktree path escaped its root".into());
    }
    if fs::symlink_metadata(candidate).is_ok_and(|metadata| metadata.file_type().is_symlink()) {
        return Err("managed worktree path is a symbolic link".into());
    }
    let removal =
        crate::operation::process::ProcessSpec::new("git", crate::operation::policy::WORKTREE)
            .args([
                OsString::from("-C"),
                OsString::from(repository),
                OsString::from("worktree"),
                OsString::from("remove"),
                OsString::from("--force"),
                candidate.as_os_str().to_owned(),
            ])
            .output_limit_bytes(32 * 1024);
    if crate::operation::process::run(removal, None).await.is_err() && candidate.exists() {
        tokio::fs::remove_dir_all(candidate)
            .await
            .map_err(|error| error.to_string())?;
    }
    let prune =
        crate::operation::process::ProcessSpec::new("git", crate::operation::policy::WORKTREE)
            .args([
                OsString::from("-C"),
                OsString::from(repository),
                OsString::from("worktree"),
                OsString::from("prune"),
                OsString::from("--expire"),
                OsString::from("now"),
            ])
            .output_limit_bytes(32 * 1024);
    crate::operation::process::run(prune, None)
        .await
        .map(|_| ())
        .map_err(|_| "git could not prune managed worktree metadata".to_string())
}

fn remove_empty_children(root: &Path) -> Result<(), String> {
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.to_string()),
    };
    for entry in entries {
        let path = entry.map_err(|error| error.to_string())?.path();
        let _ = remove_empty_tree(&path)?;
    }
    Ok(())
}

fn reconcile(store: &Store, visible: &VisibleRoots, private: &PrivateRoots) -> Result<(), String> {
    let started = Instant::now();
    fs::create_dir_all(&visible.root).map_err(|error| error.to_string())?;
    fs::create_dir_all(&private.root).map_err(|error| error.to_string())?;
    fs::create_dir_all(&visible.repositories).map_err(|error| error.to_string())?;
    fs::create_dir_all(&visible.worktrees).map_err(|error| error.to_string())?;
    write_marker(&visible.root.join(".exec-root.json"), "visible")?;
    write_marker(&private.root.join(".exec-private-root.json"), "private")?;
    remove_finder_metadata(visible, started)?;

    if private.review_cache.exists() {
        fs::remove_dir_all(&private.review_cache).map_err(|error| error.to_string())?;
    }
    crate::store::artifacts::ArtifactStore::new(&private.conversations)
        .retry_pending_conversation_removals()?;
    if started.elapsed() >= RECONCILE_BUDGET {
        return Ok(());
    }

    relocate_artifacts(store, visible, private, started)?;
    remove_empty_tree(&visible.root.join("artifacts"))?;
    if started.elapsed() >= RECONCILE_BUDGET {
        return Ok(());
    }
    crate::storage::relocate::relocate_directory(
        &visible.root.join("archived"),
        &private.archived,
        started,
        RECONCILE_BUDGET,
    )?;
    crate::storage::relocate::relocate_directory(
        &visible.root.join("backups"),
        &private.backups,
        started,
        RECONCILE_BUDGET,
    )?;
    if let Some(home) = visible.root.parent() {
        crate::storage::relocate::relocate_directory(
            &home.join(".exec").join("models"),
            &private.models,
            started,
            RECONCILE_BUDGET,
        )?;
        let legacy_private = home.join(".exec");
        if legacy_private.exists()
            && fs::read_dir(&legacy_private)
                .map_err(|error| error.to_string())?
                .next()
                .is_none()
        {
            fs::remove_dir(legacy_private).map_err(|error| error.to_string())?;
        }
    }
    if started.elapsed() >= RECONCILE_BUDGET {
        return Ok(());
    }

    Ok(())
}

fn remove_finder_metadata(visible: &VisibleRoots, started: Instant) -> Result<(), String> {
    for root in [&visible.root, &visible.repositories, &visible.worktrees] {
        if started.elapsed() >= RECONCILE_BUDGET {
            return Ok(());
        }
        let metadata = root.join(".DS_Store");
        match fs::remove_file(metadata) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
    }
    Ok(())
}

fn remove_empty_tree(root: &Path) -> Result<bool, String> {
    let metadata = match fs::symlink_metadata(root) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(true),
        Err(error) => return Err(error.to_string()),
    };
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Ok(false);
    }
    let entries = fs::read_dir(root)
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    for entry in entries {
        let path = entry.path();
        if !remove_empty_tree(&path)? {
            return Ok(false);
        }
    }
    fs::remove_dir(root).map_err(|error| error.to_string())?;
    Ok(true)
}

fn import_plan_draft(
    store: &Store,
    user_id: &str,
    plan_id: &str,
    root: &Path,
) -> Result<(), String> {
    if store.plan_draft(user_id, plan_id)?.is_some() {
        return Ok(());
    }
    let plans = root.join(".exec").join("plans");
    let Ok(entries) = fs::read_dir(plans) else {
        return Ok(());
    };
    let candidates = entries
        .flatten()
        .map(|entry| entry.path().join("plan.md"))
        .filter(|path| path.is_file())
        .collect::<Vec<_>>();
    if candidates.len() != 1 {
        return Ok(());
    }
    let body = fs::read_to_string(&candidates[0]).map_err(|error| error.to_string())?;
    if body.len() > 65_536 {
        return Err("legacy plan draft exceeds the supported size".into());
    }
    let digest: String = Sha256::digest(body.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    store.save_plan_draft(user_id, plan_id, &body, &digest, None)
}

fn relocate_artifacts(
    store: &Store,
    visible: &VisibleRoots,
    private: &PrivateRoots,
    started: Instant,
) -> Result<(), String> {
    let old_root = visible.root.join("artifacts");
    for artifact in store.artifact_relocation_rows(&old_root)? {
        if started.elapsed() >= RECONCILE_BUDGET {
            break;
        }
        let source = Path::new(&artifact.storage_path);
        let source_is_regular_file = fs::symlink_metadata(source)
            .map(|metadata| metadata.is_file() && !metadata.file_type().is_symlink())
            .unwrap_or(false);
        if !source.starts_with(&old_root) || !source_is_regular_file {
            continue;
        }
        let owner = safe_component(&artifact.conversation_id);
        let directory = private.conversations.join(owner);
        fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
        let identity: String = artifact
            .id
            .chars()
            .filter(|character| character.is_ascii_alphanumeric())
            .take(8)
            .collect();
        if identity.len() != 8 {
            continue;
        }
        let timestamp = chrono::DateTime::from_timestamp(artifact.created_at, 0)
            .ok_or("artifact relocation timestamp is invalid")?
            .format("%Y-%m-%d-%H%M%S");
        let label = safe_component(artifact.label.as_deref().unwrap_or("tool-output"));
        let extension = match artifact.media_type.as_str() {
            "application/json" => "json",
            "text/markdown" => "md",
            "text/html" => "html",
            _ => "txt",
        };
        let destination = directory.join(format!("{timestamp}-{label}-{identity}.{extension}"));
        if !crate::storage::relocate::copy_verified_preserving_source(
            source,
            &destination,
            started,
            RECONCILE_BUDGET,
        )? {
            break;
        }
        if file_sha256(&destination)? != artifact.sha256 {
            let _ = fs::remove_file(&destination);
            return Err("artifact relocation checksum mismatch".into());
        }
        store.repoint_artifact(&artifact.id, &artifact.storage_path, &destination)?;
        fs::remove_file(source).map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn file_sha256(path: &Path) -> Result<String, String> {
    let bytes = fs::read(path).map_err(|error| error.to_string())?;
    let digest = Sha256::digest(bytes);
    Ok(digest.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn safe_component(value: &str) -> String {
    value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '-' | '_') {
                character
            } else {
                '-'
            }
        })
        .take(128)
        .collect()
}

fn write_marker(path: &Path, kind: &str) -> Result<(), String> {
    let expected = format!("{{\"owner\":\"exec\",\"kind\":\"{kind}\",\"version\":1}}\n");
    if path.exists() {
        let actual = fs::read_to_string(path).map_err(|error| error.to_string())?;
        return (actual == expected)
            .then_some(())
            .ok_or_else(|| "managed storage root has an invalid ownership marker".to_string());
    }
    fs::write(path, expected).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn git(repository: &Path, arguments: &[&str]) {
        let status = Command::new("git")
            .arg("-C")
            .arg(repository)
            .args(arguments)
            .status()
            .unwrap();
        assert!(status.success(), "git command failed: {arguments:?}");
    }

    #[test]
    fn boot_reconciliation_wipes_review_cache_and_keeps_visible_root_code_only() {
        let root = std::env::temp_dir().join(format!("exec-reconcile-{}", uuid::Uuid::new_v4()));
        let home = root.join("home");
        let app_data = root.join("app-data");
        let visible = VisibleRoots::from_home(&home);
        let private = PrivateRoots::from_app_data(&app_data);
        fs::create_dir_all(private.review_cache.join("leaked-batch/runs")).unwrap();
        fs::write(
            private.review_cache.join("leaked-batch/runs/result"),
            b"stale",
        )
        .unwrap();
        fs::create_dir_all(visible.worktrees.join("repository")).unwrap();
        fs::create_dir_all(visible.root.join("artifacts/objects/ab")).unwrap();
        fs::write(visible.root.join(".DS_Store"), b"finder").unwrap();
        let store = Store::open_in_memory().unwrap();

        reconcile(&store, &visible, &private).unwrap();

        assert!(!private.review_cache.exists());
        assert!(!visible.root.join("artifacts").exists());
        let mut entries = fs::read_dir(&visible.root)
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        entries.sort();
        assert_eq!(
            entries,
            vec![".exec-root.json", "repositories", "worktrees"]
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn invalid_ownership_marker_stops_cleanup_without_deleting_content() {
        let root = std::env::temp_dir().join(format!("exec-reconcile-{}", uuid::Uuid::new_v4()));
        let visible = VisibleRoots::from_home(&root.join("home"));
        let private = PrivateRoots::from_app_data(&root.join("app-data"));
        fs::create_dir_all(&visible.root).unwrap();
        fs::write(visible.root.join(".exec-root.json"), b"not an Exec marker").unwrap();
        fs::write(visible.root.join("person.txt"), b"keep").unwrap();
        let store = Store::open_in_memory().unwrap();

        assert!(reconcile(&store, &visible, &private).is_err());
        assert!(visible.root.join("person.txt").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn porcelain_worktree_paths_ignore_every_other_git_field() {
        assert_eq!(
            parse_worktree_paths(
                "worktree /repo\nHEAD abc\nbranch refs/heads/main\n\nworktree /managed/wt-1\nHEAD def\ndetached\n"
            ),
            vec![PathBuf::from("/repo"), PathBuf::from("/managed/wt-1")]
        );
    }

    #[tokio::test]
    async fn managed_worktree_removal_prunes_git_registration() {
        let root = std::env::temp_dir().join(format!("exec-reconcile-{}", uuid::Uuid::new_v4()));
        let repository = root.join("repository");
        let managed_root = root.join("worktrees");
        let worktree = managed_root.join("repository-id").join("thread-id");
        fs::create_dir_all(&repository).unwrap();
        git(&repository, &["init", "-q"]);
        git(&repository, &["config", "user.name", "Exec Test"]);
        git(
            &repository,
            &["config", "user.email", "exec-test@example.invalid"],
        );
        fs::write(repository.join("README.md"), "test\n").unwrap();
        git(&repository, &["add", "README.md"]);
        git(&repository, &["commit", "-q", "-m", "initial"]);
        fs::create_dir_all(worktree.parent().unwrap()).unwrap();
        git(
            &repository,
            &[
                "worktree",
                "add",
                "-q",
                "--detach",
                worktree.to_str().unwrap(),
            ],
        );

        remove_worktree(repository.to_str().unwrap(), &worktree, &managed_root)
            .await
            .unwrap();

        assert!(!worktree.exists());
        let registrations = repository.join(".git/worktrees");
        assert!(
            !registrations.exists() || fs::read_dir(registrations).unwrap().next().is_none(),
            "Git worktree administration must be pruned with the directory"
        );
        fs::remove_dir_all(root).unwrap();
    }
}
