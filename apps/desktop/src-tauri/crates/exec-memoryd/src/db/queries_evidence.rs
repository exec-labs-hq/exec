//! Evidence behind a memory or a suggested lesson, resolved to session events.

use exec_memory_protocol::{errors::MemoryProtocolError, types::MemoryEvidenceItem};
use rusqlite::{params, Connection};

use super::session_text::{person_request, truncate_chars};

const MAX_EVIDENCE: i64 = 20;
const MAX_EXCERPT_CHARS: usize = 600;

/// Whose evidence to list.
#[derive(Clone, Copy)]
pub enum EvidenceOwner<'a> {
    Memory(&'a str),
    Candidate(&'a str),
}

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}

/// Lists evidence in session order with the referenced event's redacted text.
pub fn list_evidence(
    conn: &Connection,
    owner: EvidenceOwner<'_>,
) -> Result<Vec<MemoryEvidenceItem>, MemoryProtocolError> {
    let (column, owner_id) = match owner {
        EvidenceOwner::Memory(id) => ("memory_id", id),
        EvidenceOwner::Candidate(id) => ("candidate_id", id),
    };
    let sql = format!(
        "SELECT ev.id, ev.memory_id, ev.candidate_id,
                COALESCE(ev.trajectory_id, te.trajectory_id), ev.event_id, ev.summary,
                te.content_redacted, te.role, te.tool_name, t.harness_id, te.occurred_at
         FROM memory_evidence ev
         LEFT JOIN trajectory_events te ON te.id = ev.event_id
         LEFT JOIN trajectories t ON t.id = COALESCE(ev.trajectory_id, te.trajectory_id)
         WHERE ev.{column} = ?1
         ORDER BY te.occurred_at IS NULL, te.occurred_at, te.sequence, ev.id
         LIMIT ?2"
    );
    let mut statement = conn.prepare(&sql).map_err(internal)?;
    let rows = statement
        .query_map(params![owner_id, MAX_EVIDENCE], |row| {
            let role: Option<String> = row.get(7)?;
            let content: Option<String> = row.get(6)?;
            let excerpt = content.and_then(|text| {
                let text = if role.as_deref() == Some("user") {
                    person_request(&text)?
                } else {
                    text.trim().to_string()
                };
                (!text.is_empty()).then(|| truncate_chars(&text, MAX_EXCERPT_CHARS))
            });
            Ok(MemoryEvidenceItem {
                id: row.get(0)?,
                memory_id: row.get(1)?,
                candidate_id: row.get(2)?,
                trajectory_id: row.get(3)?,
                event_id: row.get(4)?,
                summary: row.get(5)?,
                excerpt,
                role,
                tool_name: row.get(8)?,
                harness_id: row.get(9)?,
                occurred_at: row.get(10)?,
            })
        })
        .map_err(internal)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(internal)
}
