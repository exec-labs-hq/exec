//! Publish complete archives without overwriting existing files.

use std::io::{self, Write};
use std::path::{Path, PathBuf};

use chrono::{DateTime, Utc};

const MAX_NAME_ATTEMPTS: u32 = 100;

#[derive(Debug)]
pub struct Saved {
    pub path: PathBuf,
    pub file_name: String,
}

/// Write an owner-only temporary file beside the final archive, then publish it.
pub fn write_unique(dir: &Path, now: DateTime<Utc>, bytes: &[u8]) -> io::Result<Saved> {
    let mut builder = tempfile::Builder::new();
    builder.prefix(".Exec-diagnostics-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(std::fs::Permissions::from_mode(0o600));
    }
    let mut staged = builder.tempfile_in(dir)?;
    staged.write_all(bytes)?;
    staged.as_file().sync_all()?;

    let stamp = now.format("%Y%m%d-%H%M%S");
    for attempt in 0..MAX_NAME_ATTEMPTS {
        let file_name = match attempt {
            0 => format!("Exec-diagnostics-{stamp}.zip"),
            n => format!("Exec-diagnostics-{stamp}-{n}.zip"),
        };
        let path = dir.join(&file_name);
        match staged.persist_noclobber(&path) {
            Ok(_) => return Ok(Saved { path, file_name }),
            Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => {
                staged = error.file;
            }
            Err(error) => return Err(error.error),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "no free file name",
    ))
}
