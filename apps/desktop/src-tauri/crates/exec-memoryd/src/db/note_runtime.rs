//! Verified paths and runtime metadata for the note-backed query facade.

use exec_memory_protocol::MemoryProtocolError;
use rusqlite::{params, Connection};
use std::path::Path;

pub fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}

/// Called by startup after ownership and migration, before ingest or readiness.
pub fn configure(
    conn: &Connection,
    notes_root: &Path,
    recovery_root: &Path,
) -> Result<(), MemoryProtocolError> {
    for path in [notes_root, recovery_root] {
        let meta = std::fs::symlink_metadata(path).map_err(internal)?;
        if !meta.is_dir() || meta.file_type().is_symlink() {
            return Err(MemoryProtocolError::InvalidRequest(
                "Memory paths must be real directories".into(),
            ));
        }
    }
    let notes = notes_root.canonicalize().map_err(internal)?;
    let recovery = recovery_root.canonicalize().map_err(internal)?;
    conn.execute("INSERT INTO memory_runtime_config(id,notes_root,recovery_root) VALUES(1,?1,?2)
        ON CONFLICT(id) DO UPDATE SET notes_root=excluded.notes_root,recovery_root=excluded.recovery_root",
        params![notes.to_string_lossy(), recovery.to_string_lossy()]).map_err(internal)?;
    Ok(())
}

pub fn paths(
    conn: &Connection,
) -> Result<(std::path::PathBuf, std::path::PathBuf), MemoryProtocolError> {
    conn.query_row(
        "SELECT notes_root,recovery_root FROM memory_runtime_config WHERE id=1",
        [],
        |r| {
            Ok((
                std::path::PathBuf::from(r.get::<_, String>(0)?),
                std::path::PathBuf::from(r.get::<_, String>(1)?),
            ))
        },
    )
    .map_err(internal)
}
