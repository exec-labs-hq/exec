//! Cursor generations include source bytes, runtime scoring signals, and final order.
use exec_memory_protocol::{MemoryProtocolError, MemoryRecord};
use serde::{Deserialize, Serialize};
#[derive(Serialize, Deserialize)]
pub(super) struct Cursor {
    pub generation: String,
    pub filters: String,
    pub offset: usize,
}
pub(super) fn source_generation(records: &[MemoryRecord]) -> String {
    crate::notes::content_hash(
        &serde_json::to_vec(
            &records
                .iter()
                .map(|memory| {
                    (
                        &memory.id,
                        &memory.path,
                        memory
                            .read_ref
                            .as_ref()
                            .map(|reference| &reference.content_hash),
                        memory.helpful_count,
                        memory.harmful_count,
                    )
                })
                .collect::<Vec<_>>(),
        )
        .unwrap(),
    )
}
pub(super) fn ranked_generation(source: &str, scored: &[(MemoryRecord, f64)]) -> String {
    // Recency can change order as time passes, without changing file bytes or feedback.
    let order = scored
        .iter()
        .map(|(memory, _)| (&memory.id, &memory.path))
        .collect::<Vec<_>>();
    crate::notes::content_hash(&serde_json::to_vec(&(source, order)).unwrap())
}
pub(super) fn offset(
    cursor: Option<&str>,
    generation: &str,
    filters: &str,
) -> Result<usize, MemoryProtocolError> {
    let Some(cursor) = cursor else {
        return Ok(0);
    };
    let cursor: Cursor = serde_json::from_str(cursor)
        .map_err(|_| MemoryProtocolError::InvalidRequest("Invalid memory cursor".into()))?;
    if cursor.generation != generation || cursor.filters != filters {
        return Err(MemoryProtocolError::Conflict(
            "Memory results changed; start a fresh page".into(),
        ));
    }
    Ok(cursor.offset)
}
