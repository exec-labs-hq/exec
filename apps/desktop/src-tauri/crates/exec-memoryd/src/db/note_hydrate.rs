//! Turn one internal catalog version marker into a fresh, opaque read reference.
use super::{note_access, note_runtime::internal};
use exec_memory_protocol::{CheckoutContext, MemoryProtocolError, MemoryRecord, MemoryScopeKind};
use rusqlite::Connection;
use std::path::Path;

pub fn hydrate_record(
    conn: &Connection,
    record: &mut MemoryRecord,
) -> Result<(), MemoryProtocolError> {
    let path = record
        .path
        .as_deref()
        .ok_or_else(|| internal("Missing note snapshot path"))?;
    let path = Path::new(path);
    let reference = record
        .read_ref
        .as_ref()
        .ok_or_else(|| internal("Missing note snapshot version"))?;
    let store = note_access::store(conn)?;
    let lane = if record.scope_kind == MemoryScopeKind::UserGlobal {
        store.personal_lane().map_err(note_access::note_error)?
    } else {
        let root = path
            .parent()
            .and_then(Path::parent)
            .and_then(Path::parent)
            .ok_or_else(|| internal("Invalid project note snapshot"))?;
        let context = CheckoutContext {
            project_id: record
                .scope_id
                .clone()
                .ok_or_else(|| internal("Missing project scope"))?,
            root_path: root.to_string_lossy().into_owned(),
            session_id: None,
        };
        note_access::checkout_lane(&store, &context)?
    };
    let read = store
        .read_snapshot(&lane, path, &record.id, reference, record.status)
        .map_err(note_access::note_error)?;
    record.read_ref = Some(read.read_ref);
    Ok(())
}
