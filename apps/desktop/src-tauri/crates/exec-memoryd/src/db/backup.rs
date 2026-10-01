//! Backup management for memory.db.

use chrono::Utc;
use std::fs;
use std::path::{Path, PathBuf};

pub const MAX_BACKUPS_RETAINED: usize = 2;

/// Creates a point-in-time copy of memory.db in the designated backups directory.
pub fn create_backup(db_path: &Path, backup_dir: &Path) -> std::io::Result<PathBuf> {
    if !db_path.exists() {
        return Ok(backup_dir.join("memory.db.empty"));
    }

    let timestamp = Utc::now().format("%Y%m%d%H%M%S");
    let dest_name = format!("memory-{timestamp}.db.bak");
    let dest_path = backup_dir.join(dest_name);

    fs::copy(db_path, &dest_path)?;
    prune_old_backups(backup_dir, MAX_BACKUPS_RETAINED)?;

    Ok(dest_path)
}

/// Prunes old backups keeping at most `max_retain` newest files.
pub fn prune_old_backups(backup_dir: &Path, max_retain: usize) -> std::io::Result<()> {
    if !backup_dir.is_dir() {
        return Ok(());
    }

    let mut entries = Vec::new();
    for entry in fs::read_dir(backup_dir)?.flatten() {
        let path = entry.path();
        if path.is_file() && path.extension().and_then(|e| e.to_str()) == Some("bak") {
            if let Ok(meta) = entry.metadata() {
                if let Ok(modified) = meta.modified() {
                    entries.push((path, modified));
                }
            }
        }
    }

    // Sort by modified time descending (newest first)
    entries.sort_by_key(|b| std::cmp::Reverse(b.1));

    if entries.len() > max_retain {
        for (old_path, _) in entries.into_iter().skip(max_retain) {
            let _ = fs::remove_file(old_path);
        }
    }

    Ok(())
}
