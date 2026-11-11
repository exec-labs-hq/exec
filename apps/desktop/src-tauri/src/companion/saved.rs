//! The pill's last position, kept across restarts.
//!
//! One tiny JSON file in the app data folder. A write replaces the whole file in one step, and a
//! file that cannot be used is ignored: the pill then simply starts bottom-center, as on a first run.

use std::fs;
use std::io::{self, Write};
use std::path::Path;

use serde::{Deserialize, Serialize};

pub(super) const FILE_NAME: &str = "companion-position.json";

/// A real file is a few bytes. Refusing a large one keeps a wrong file out of memory.
const MAX_FILE_BYTES: u64 = 1024;
/// Logical points. Far beyond any real arrangement of screens, so a damaged value is refused.
const LIMIT: i32 = 100_000;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Saved {
    x: i32,
    y: i32,
}

/// The saved position, or `None` for a first run or a file that is not usable.
pub(super) fn load(path: &Path) -> Option<(i32, i32)> {
    if fs::metadata(path).ok()?.len() > MAX_FILE_BYTES {
        return None;
    }
    let saved: Saved = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    (saved.x.abs() <= LIMIT && saved.y.abs() <= LIMIT).then_some((saved.x, saved.y))
}

/// Replace the file so a reader sees the old or the new content, never half.
pub(super) fn save(path: &Path, (x, y): (i32, i32)) -> io::Result<()> {
    let bytes = serde_json::to_vec(&Saved { x, y })
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "not serializable"))?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let staging = path.with_extension("json.tmp");
    let mut file = fs::File::create(&staging)?;
    file.write_all(&bytes)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&staging, path).inspect_err(|_| {
        let _ = fs::remove_file(&staging);
    })
}

/// A fresh, empty folder for a test, named so parallel tests never share one.
#[cfg(test)]
pub(super) fn scratch(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("exec-companion-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[cfg(test)]
#[path = "saved_tests.rs"]
mod tests;
