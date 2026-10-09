//! Console union listing; read references preserve the winning original checkout.
use super::note_access;
use exec_memory_protocol::responses::{MemoryListCounts, MemoryPage};
use exec_memory_protocol::{MemoryProtocolError, MemoryStatus};
use rusqlite::Connection;
pub fn list_memories(
    conn: &Connection,
    status: Option<MemoryStatus>,
    query: Option<&str>,
    project: Option<&str>,
    limit: usize,
    cursor: Option<&str>,
) -> Result<MemoryPage, MemoryProtocolError> {
    let mut records = note_access::all_records(conn, project, None, true)?;
    let counts = MemoryListCounts {
        active: records
            .iter()
            .filter(|m| m.status == MemoryStatus::Active)
            .count(),
        archived: records
            .iter()
            .filter(|m| m.status == MemoryStatus::Archived)
            .count(),
        all: records.len(),
    };
    let query = query
        .map(str::trim)
        .filter(|q| !q.is_empty())
        .map(str::to_lowercase);
    if query.as_ref().is_some_and(|q| q.len() > 2000) {
        return Err(MemoryProtocolError::InvalidRequest(
            "Memory-list query is too long".into(),
        ));
    }
    records.retain(|m| {
        status.is_none_or(|s| m.status == s)
            && query.as_ref().is_none_or(|q| {
                format!("{} {} {}", m.title, m.body, m.labels.join(" "))
                    .to_lowercase()
                    .contains(q)
            })
    });
    records.sort_by(|a, b| {
        b.updated_at
            .cmp(&a.updated_at)
            .then_with(|| b.id.cmp(&a.id))
    });
    if let Some(cursor) = cursor {
        let (time, id) = cursor.rsplit_once(':').ok_or_else(|| {
            MemoryProtocolError::InvalidRequest("Invalid memory-list cursor".into())
        })?;
        let time = time.parse::<i64>().map_err(|_| {
            MemoryProtocolError::InvalidRequest("Invalid memory-list cursor".into())
        })?;
        records.retain(|m| (m.updated_at, m.id.as_str()) < (time, id));
    }
    let limit = limit.clamp(1, 100);
    let more = records.len() > limit;
    records.truncate(limit);
    let next_cursor = if more {
        records.last().map(|m| format!("{}:{}", m.updated_at, m.id))
    } else {
        None
    };
    for record in &mut records {
        note_access::hydrate_record(conn, record)?;
    }
    Ok(MemoryPage {
        memories: records,
        counts,
        next_cursor,
    })
}
