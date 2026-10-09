//! Load runtime ranking counters once for a catalog snapshot.
use exec_memory_protocol::{MemoryProtocolError, MemoryRecord};
use rusqlite::Connection;
use std::collections::HashMap;
pub(super) type Usage = (u32, u32, u32, Option<i64>);
pub(super) fn load(
    conn: &Connection,
    ids: &[&str],
) -> Result<HashMap<String, Usage>, MemoryProtocolError> {
    let mut usage = HashMap::new();
    for chunk in ids.chunks(400) {
        let placeholders = std::iter::repeat_n("?", chunk.len())
            .collect::<Vec<_>>()
            .join(",");
        let mut statement=conn.prepare_cached(&format!("SELECT memory_id,helpful_count,harmful_count,confirmed_count,last_used_at FROM memory_usage WHERE memory_id IN ({placeholders})")).map_err(super::note_runtime::internal)?;
        let rows = statement
            .query_map(rusqlite::params_from_iter(chunk.iter().copied()), |row| {
                Ok((
                    row.get(0)?,
                    (row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?),
                ))
            })
            .map_err(super::note_runtime::internal)?;
        usage.extend(
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(super::note_runtime::internal)?,
        );
    }
    Ok(usage)
}
pub(super) fn apply(record: &mut MemoryRecord, usage: Usage) {
    (
        record.helpful_count,
        record.harmful_count,
        record.confirmed_count,
        record.last_used_at,
    ) = usage;
}
