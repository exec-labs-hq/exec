//! One personal file save: serialized per file, pinned to one descriptor, proven against the
//! exact version the person opened. Nothing is reopened by path between the proof and the commit.
use std::collections::HashSet;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

use crate::fs::{pin_regular_file, read_regular_file, HandleRead, EDITABLE_LIMIT};
use crate::reliability::ServiceError;

/// Saves running at once across all chats. A further save is told to retry, never queued.
const MAX_ACTIVE_SAVES: usize = 32;

fn gate() -> &'static Mutex<HashSet<String>> {
    static GATE: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    GATE.get_or_init(Mutex::default)
}

/// Holds one file's save slot. Non-blocking and bounded.
struct Slot(String);

impl Slot {
    fn take(key: String) -> Result<Self, ServiceError> {
        let mut held = gate().lock().map_err(|_| ServiceError::internal())?;
        if held.len() >= MAX_ACTIVE_SAVES || !held.insert(key.clone()) {
            return Err(ServiceError::new(
                "busy",
                "This file is being saved. Try again in a moment.",
                true,
            ));
        }
        Ok(Self(key))
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        if let Ok(mut held) = gate().lock() {
            held.remove(&self.0);
        }
    }
}

/// What the person opened: both must still match the bytes on disk.
pub(super) struct Expected<'a> {
    pub modified_at: u64,
    pub sha256: &'a str,
}

fn conflict() -> ServiceError {
    ServiceError::new(
        "conflict",
        "The file changed on disk. Reopen it before saving.",
        false,
    )
}

fn unavailable() -> ServiceError {
    ServiceError::new("not_found", "This result is no longer available.", false)
}

fn too_large() -> ServiceError {
    ServiceError::new(
        "file_too_large",
        "This file is too large to save in the normal editor.",
        false,
    )
}

/// `before_write` runs under the slot, after the replacement is flushed and immediately before the
/// replacing rename: it is where the caller re-checks scope, archive state and the account.
pub(super) fn save(
    folder: &Path,
    relative: &str,
    content: &str,
    expected: &Expected<'_>,
    before_write: &dyn Fn() -> Result<(), ServiceError>,
) -> Result<HandleRead, ServiceError> {
    if content.len() as u64 > EDITABLE_LIMIT {
        return Err(too_large());
    }
    let relative_path = Path::new(relative);
    let _slot = Slot::take(folder.join(relative).to_string_lossy().into_owned())?;
    // One walk, one descriptor: hash, times and permissions all come from this file.
    let mut pinned = pin_regular_file(folder, relative_path).ok_or_else(unavailable)?;
    let before = pinned.read(relative_path).ok_or_else(unavailable)?;
    let Some(current) = before.sha256.as_deref() else {
        return Err(too_large());
    };
    if before.metadata.modified_at != expected.modified_at || current != expected.sha256 {
        return Err(conflict());
    }
    pinned.replace(content, before_write)?;
    read_regular_file(folder, relative_path).ok_or_else(unavailable)
}
