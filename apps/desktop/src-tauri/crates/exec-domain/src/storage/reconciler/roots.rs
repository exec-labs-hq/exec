use std::fs;
use std::path::Path;
use std::time::Instant;

use crate::paths::{PrivateRoots, VisibleRoots};
use crate::store::Store;

use super::artifacts::relocate_artifacts;
use super::RECONCILE_BUDGET;

pub(super) fn reconcile(
    store: &Store,
    visible: &VisibleRoots,
    private: &PrivateRoots,
) -> Result<(), String> {
    let started = Instant::now();
    fs::create_dir_all(&visible.root).map_err(|error| error.to_string())?;
    fs::create_dir_all(&private.root).map_err(|error| error.to_string())?;
    fs::create_dir_all(&visible.repositories).map_err(|error| error.to_string())?;
    fs::create_dir_all(&visible.worktrees).map_err(|error| error.to_string())?;
    write_marker(&visible.root.join(".exec-root.json"), "visible")?;
    write_marker(&private.root.join(".exec-private-root.json"), "private")?;
    remove_finder_metadata(visible, started)?;

    if private.retired_review_cache.exists() {
        fs::remove_dir_all(&private.retired_review_cache).map_err(|error| error.to_string())?;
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

pub(super) fn remove_empty_children(root: &Path) -> Result<(), String> {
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

    #[test]
    fn boot_reconciliation_wipes_the_retired_review_cache_and_keeps_visible_root_code_only() {
        let root = std::env::temp_dir().join(format!("exec-reconcile-{}", uuid::Uuid::new_v4()));
        let home = root.join("home");
        let app_data = root.join("app-data");
        let visible = VisibleRoots::from_home(&home);
        let private = PrivateRoots::from_app_data(&app_data);
        fs::create_dir_all(private.retired_review_cache.join("leaked-batch/runs")).unwrap();
        fs::write(
            private
                .retired_review_cache
                .join("leaked-batch/runs/result"),
            b"stale",
        )
        .unwrap();
        fs::create_dir_all(visible.worktrees.join("repository")).unwrap();
        fs::create_dir_all(visible.root.join("artifacts/objects/ab")).unwrap();
        fs::write(visible.root.join(".DS_Store"), b"finder").unwrap();
        let store = Store::open_in_memory().unwrap();

        reconcile(&store, &visible, &private).unwrap();

        assert!(!private.retired_review_cache.exists());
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
}
