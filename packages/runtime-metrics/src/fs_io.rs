//! Owner-only (`0700` / `0600`) atomic file helpers for metrics state.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;

/// Creates `directory` (and parents) with owner-only `0700` permissions on Unix.
pub fn ensure_private_dir(directory: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true).mode(0o700);
        builder.create(directory)?;
        fs::set_permissions(directory, fs::Permissions::from_mode(0o700))?;
    }
    #[cfg(not(unix))]
    {
        fs::create_dir_all(directory)?;
    }
    Ok(())
}

/// Writes `bytes` to `path` via a sibling `.tmp` file (`0600` on Unix), `sync_all`s
/// the file, renames it into place, and syncs the parent directory.
pub fn write_private_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let directory = path.parent().unwrap_or_else(|| Path::new("."));
    ensure_private_dir(directory)?;
    let stem = if path.extension().and_then(|e| e.to_str()) == Some("json") {
        path.file_stem().and_then(|s| s.to_str()).unwrap_or("batch")
    } else {
        path.file_name().and_then(|s| s.to_str()).unwrap_or("state")
    };
    let temporary = directory.join(format!("{stem}.tmp"));
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&temporary)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    if let Err(err) = file.write_all(bytes).and_then(|()| file.sync_all()) {
        drop(file);
        let _ = fs::remove_file(&temporary);
        return Err(err);
    }
    drop(file);
    if let Err(err) = fs::rename(&temporary, path) {
        let _ = fs::remove_file(&temporary);
        return Err(err);
    }
    sync_dir(directory);
    Ok(())
}

/// Syncs directory metadata after an atomic rename or removal when supported.
pub fn sync_dir(directory: &Path) {
    if let Ok(dir) = fs::File::open(directory) {
        let _ = dir.sync_all();
    }
}
