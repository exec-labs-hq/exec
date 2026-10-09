//! Materialize read references only for the selected search results.
use super::lexical::Document;
use exec_memory_protocol::{responses::MemorySearchPage, MemoryProtocolError};
use rusqlite::Connection;
use std::collections::HashMap;

pub(super) fn hydrate(
    conn: &Connection,
    page: &mut MemorySearchPage,
    documents: &[Document],
) -> Result<(), MemoryProtocolError> {
    let by_path = documents
        .iter()
        .map(|doc| {
            (
                (doc.memory.id.as_str(), doc.memory.path.as_deref()),
                &doc.memory,
            )
        })
        .collect::<HashMap<_, _>>();
    for result in &mut page.results {
        let source = by_path
            .get(&(result.memory_id.as_str(), result.path.as_deref()))
            .ok_or_else(|| MemoryProtocolError::Internal("Missing search snapshot".into()))?;
        let mut memory = (**source).clone();
        crate::db::note_access::hydrate_record(conn, &mut memory)?;
        result.read_ref = memory.read_ref;
        result.path = memory.path;
    }
    Ok(())
}
