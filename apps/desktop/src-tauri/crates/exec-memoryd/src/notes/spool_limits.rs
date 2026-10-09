use super::{dir::Dir, NoteError, Result};
use std::time::{Duration, Instant};

pub(crate) const MAX_BYTES: u64 = 256 * 1024 * 1024;
pub(crate) fn used_bytes(root: &Dir) -> Result<u64> {
    let started = Instant::now();
    let mut used = 0;
    for name in root.names()? {
        let operation = root.child(&name, false, true)?;
        let files = operation.names()?;
        if files.len() > 64 {
            return Err(NoteError::Limit);
        }
        for file in files {
            used += operation.read(&file, 4 * 1024 * 1024)?.len() as u64;
            if used > MAX_BYTES || started.elapsed() > Duration::from_secs(5) {
                return Err(NoteError::Limit);
            }
        }
    }
    Ok(used)
}
