//! Scope-bound, deterministic suspect selection for memory intake.

use chrono::Utc;
use rusqlite::{params, Connection};

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::{MemoryDraft, MemoryRecord, SimilarMemory};

use crate::db::queries_memory::scope_str;
use crate::db::queries_memory_state::{map_memory_row, MEMORY_SELECT};
use crate::fingerprint::memory_fingerprint;
use crate::judge::thresholds::SUSPECTS_MAX;

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}

pub fn exact_memory(
    conn: &Connection,
    draft: &MemoryDraft,
) -> Result<Option<MemoryRecord>, MemoryProtocolError> {
    let fingerprint = memory_fingerprint(&draft.title, &draft.lines);
    let mut stmt = conn
        .prepare(&format!(
            "{MEMORY_SELECT} WHERE m.scope_kind = ?1 AND COALESCE(m.scope_id, '') = COALESCE(?2, '')
             AND m.fingerprint = ?3 AND m.status IN ('active', 'archived')"
        ))
        .map_err(internal)?;
    let mut rows = stmt
        .query(params![
            scope_str(draft.scope_kind),
            draft.scope_id,
            fingerprint
        ])
        .map_err(internal)?;
    rows.next()
        .map_err(internal)?
        .map(map_memory_row)
        .transpose()
        .map_err(internal)
}

pub fn select_suspects(
    conn: &Connection,
    draft: &MemoryDraft,
) -> Result<Vec<MemoryRecord>, MemoryProtocolError> {
    let mut stmt = conn
        .prepare(&format!(
            "{MEMORY_SELECT} WHERE m.scope_kind = ?1 AND COALESCE(m.scope_id, '') = COALESCE(?2, '')
             AND m.status IN ('active', 'archived')"
        ))
        .map_err(internal)?;
    let rows = stmt
        .query_map(
            params![scope_str(draft.scope_kind), draft.scope_id],
            map_memory_row,
        )
        .map_err(internal)?;
    let now = Utc::now().timestamp();
    let draft_words: Vec<String> = draft
        .title
        .split_whitespace()
        .map(str::to_lowercase)
        .collect();
    let mut scored: Vec<(i64, MemoryRecord)> = rows
        .map(|row| row.map_err(internal))
        .collect::<Result<Vec<_>, _>>()?
        .into_iter()
        .filter_map(|memory| {
            let shared_labels = memory
                .labels
                .iter()
                .filter(|label| draft.labels.contains(*label))
                .count() as i64;
            let title = memory.title.to_lowercase();
            let body = memory.body.to_lowercase();
            let fts_bucket = draft_words
                .iter()
                .any(|word| title.contains(word) || body.contains(word))
                as i64;
            let recency_bucket = (memory.updated_at >= now - 30 * 24 * 60 * 60) as i64;
            let score = 3 * shared_labels + 2 * fts_bucket + recency_bucket;
            // Recency only breaks ties among candidates that share an actual
            // label or text signal. A recent but unrelated memory is not similar.
            (shared_labels > 0 || fts_bucket > 0).then_some((score, memory))
        })
        .collect();
    scored.sort_by(|(left_score, left), (right_score, right)| {
        right_score
            .cmp(left_score)
            .then_with(|| right.updated_at.cmp(&left.updated_at))
            .then_with(|| left.id.cmp(&right.id))
    });
    Ok(scored
        .into_iter()
        .take(SUSPECTS_MAX)
        .map(|(_, memory)| memory)
        .collect())
}

pub fn cards(memories: &[MemoryRecord]) -> Vec<SimilarMemory> {
    memories
        .iter()
        .map(|memory| SimilarMemory {
            id: memory.id.clone(),
            title: memory.title.clone(),
            first_lines: memory.body.lines().take(2).map(str::to_string).collect(),
            labels: memory.labels.clone(),
            status: memory.status,
            archived_at: memory.archived_at,
        })
        .collect()
}

/// Stable, bounded label vocabulary for the intake rubric.
pub fn known_labels(
    conn: &Connection,
    draft: &MemoryDraft,
) -> Result<Vec<String>, MemoryProtocolError> {
    let mut stmt = conn
        .prepare(
            "SELECT labels FROM memories
             WHERE scope_kind = ?1 AND COALESCE(scope_id, '') = COALESCE(?2, '')
               AND status IN ('active', 'archived')",
        )
        .map_err(internal)?;
    let rows = stmt
        .query_map(
            params![scope_str(draft.scope_kind), draft.scope_id],
            |row| row.get::<_, String>(0),
        )
        .map_err(internal)?;
    let mut labels: Vec<String> = rows
        .filter_map(Result::ok)
        .flat_map(|value| {
            value
                .split_whitespace()
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .collect();
    labels.sort();
    labels.dedup();
    labels.truncate(30);
    Ok(labels)
}
