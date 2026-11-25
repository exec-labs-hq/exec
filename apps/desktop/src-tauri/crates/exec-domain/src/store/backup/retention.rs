use std::fs;
use std::path::Path;

use chrono::NaiveDateTime;

use super::snapshot::sync_backup_directory;

/// Explicit reclaim removes the retired dated snapshot format. The rolling
/// checkpoint, migration safety copies, and other files are outside its scope.
pub fn retire_stale_backups(root: &Path) -> Result<(), String> {
    match fs::symlink_metadata(root) {
        Ok(metadata) if metadata.is_dir() => {}
        Ok(_) => return Err("backup location is not a directory".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.to_string()),
    }
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.to_string()),
    };
    let mut removed = false;
    for entry in entries {
        let entry = entry.map_err(|error| error.to_string())?;
        let path = entry.path();
        if !is_dated_snapshot(&path) {
            continue;
        }
        match entry.file_type() {
            Ok(kind) if kind.is_file() => {}
            Ok(_) => continue,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error.to_string()),
        }
        match fs::remove_file(path) {
            Ok(()) => removed = true,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
    }
    if removed {
        sync_backup_directory(root).map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn is_dated_snapshot(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .and_then(|name| name.strip_prefix("exec-")?.strip_suffix(".db"))
        .is_some_and(|timestamp| {
            const FORMAT: &str = "%Y-%m-%d-%H%M%S";
            NaiveDateTime::parse_from_str(timestamp, FORMAT)
                .is_ok_and(|parsed| parsed.format(FORMAT).to_string() == timestamp)
        })
}
