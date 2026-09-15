use std::collections::HashSet;
use std::path::Path;

use chrono::{Datelike, NaiveDateTime};

pub const DAILY_BACKUP_RETENTION: usize = 7;
pub const WEEKLY_BACKUP_RETENTION: usize = 4;

/// Keep the seven newest daily backups plus one older backup from each of the
/// four newest ISO weeks. Unrecognized files are never deleted.
pub fn retire_stale_backups(root: &Path) -> Result<(), String> {
    let entries = match std::fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.to_string()),
    };
    let mut backups = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let stem = path.file_stem()?.to_str()?;
            let timestamp = stem.strip_prefix("exec-")?;
            let parsed = NaiveDateTime::parse_from_str(timestamp, "%Y-%m-%d-%H%M%S").ok()?;
            (path.extension().is_some_and(|extension| extension == "db")).then_some((parsed, path))
        })
        .collect::<Vec<_>>();
    backups.sort_by_key(|entry| std::cmp::Reverse(entry.0));

    let mut keep = HashSet::new();
    for (_, path) in backups.iter().take(DAILY_BACKUP_RETENTION) {
        keep.insert(path.clone());
    }
    let mut weeks = HashSet::new();
    for (timestamp, path) in backups.iter().skip(DAILY_BACKUP_RETENTION) {
        let week = (timestamp.iso_week().year(), timestamp.iso_week().week());
        if weeks.len() < WEEKLY_BACKUP_RETENTION && weeks.insert(week) {
            keep.insert(path.clone());
        }
    }
    for (_, path) in backups {
        if !keep.contains(&path) {
            std::fs::remove_file(path).map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}
