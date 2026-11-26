//! Candidate proposal and review queries for exec.db.

mod approval;
mod ownership;

use chrono::Utc;
use exec_memory_protocol::{errors::MemoryProtocolError, types::*};
use rusqlite::{params, Connection, OptionalExtension, Row};

use super::{
    candidate_encoding::enum_name, queries_memory::parse_scope, queries_memory_state::split_labels,
};

pub use approval::{approve_candidate, CandidateApproval};

pub(crate) fn internal(e: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(e.to_string())
}

pub(crate) const CANDIDATE_SELECT: &str =
    "SELECT id, scope_kind, scope_id, title, body, labels, applies_when, refs_json,
        status, origin, confidence, created_at, reviewed_at, source_trajectory_id,
        relation, target_memory_id, writer_harness_id, scores_json FROM memory_candidates";

/// Scans always record how a lesson relates to existing memory, so a missing or unknown
/// relation is a corrupt row, not an implied `new`.
fn relation(stored: Option<String>, column: usize) -> rusqlite::Result<CandidateRelation> {
    match stored.as_deref() {
        Some("new") => Ok(CandidateRelation::New),
        Some("adds_detail") => Ok(CandidateRelation::AddsDetail),
        Some("replaces") => Ok(CandidateRelation::Replaces),
        other => Err(rusqlite::Error::FromSqlConversionFailure(
            column,
            rusqlite::types::Type::Text,
            format!("unknown candidate relation {other:?}").into(),
        )),
    }
}

/// A listed row: where it sits in the paging order, and its record when it is readable.
pub(crate) struct ListedCandidate {
    pub id: String,
    pub created_at: i64,
    pub record: Option<MemoryCandidateRecord>,
}

/// Reads a row for a list. A row that cannot be read is left out, not fatal, so one bad
/// row never hides the good ones; its place in the paging order is still kept so paging
/// moves past it.
pub(crate) fn map_listed_candidate(row: &Row) -> rusqlite::Result<ListedCandidate> {
    let id: String = row.get(0)?;
    let created_at: i64 = row.get(11)?;
    let record = match map_candidate_row(row) {
        Ok(record) => Some(record),
        Err(_error) => {
            tracing::warn!(target: "exec-memoryd", candidate_id = %id, "skipped unreadable candidate");
            None
        }
    };
    Ok(ListedCandidate {
        id,
        created_at,
        record,
    })
}

pub(crate) fn map_candidate_row(row: &Row) -> rusqlite::Result<MemoryCandidateRecord> {
    let scope: String = row.get(1)?;
    let labels: String = row.get(5)?;
    let refs: String = row.get(7)?;
    let status: String = row.get(8)?;
    let origin: String = row.get(9)?;
    let confidence: f64 = row.get(10)?;
    // Scans are the only writer, so any other origin is a corrupt row, not an older kind.
    if origin != "scan" {
        return Err(rusqlite::Error::FromSqlConversionFailure(
            9,
            rusqlite::types::Type::Text,
            format!("unknown candidate origin {origin:?}").into(),
        ));
    }
    Ok(MemoryCandidateRecord {
        id: row.get(0)?,
        scope_kind: parse_scope(&scope),
        scope_id: row.get(2)?,
        title: row.get(3)?,
        body: row.get(4)?,
        labels: split_labels(&labels),
        applies_when: row.get(6)?,
        refs: serde_json::from_str(&refs).unwrap_or_default(),
        status: match status.as_str() {
            "approved" => CandidateStatus::Approved,
            "dismissed" => CandidateStatus::Dismissed,
            _ => CandidateStatus::Pending,
        },
        origin: CandidateOrigin::Scan,
        confidence,
        confidence_level: crate::judge::confidence::level(confidence),
        created_at: row.get(11)?,
        reviewed_at: row.get(12)?,
        source_trajectory_id: row.get(13)?,
        relation: relation(row.get::<_, Option<String>>(14)?, 14)?,
        target_memory_id: row.get(15)?,
        writer_harness_id: row.get(16)?,
        scores: row
            .get::<_, Option<String>>(17)?
            .and_then(|value| serde_json::from_str(&value).ok()),
    })
}

/// Compatibility list used by existing internal callers without a project filter.
pub fn list_candidates(
    conn: &Connection,
    status: Option<CandidateStatus>,
    limit: usize,
) -> Result<Vec<MemoryCandidateRecord>, MemoryProtocolError> {
    super::queries_candidate_list::list_candidates_for_project(conn, status, None, limit)
}

pub fn update_candidate(
    conn: &mut Connection,
    candidate_id: &str,
    title: &str,
    body: &str,
    scope_kind: MemoryScopeKind,
    scope_id: Option<&str>,
) -> Result<MemoryCandidateRecord, MemoryProtocolError> {
    ownership::require_unowned(conn, candidate_id)?;
    let scope_id = if scope_kind == MemoryScopeKind::Project {
        Some(
            scope_id
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .ok_or_else(|| {
                    MemoryProtocolError::InvalidRequest(
                        "Choose a project for this suggested lesson".into(),
                    )
                })?,
        )
    } else {
        None
    };
    let content_hash = crate::fingerprint::memory_fingerprint(
        title,
        &body.lines().map(str::to_string).collect::<Vec<_>>(),
    );
    let updated = conn
        .execute(
            "UPDATE memory_candidates SET title = ?1, body = ?2, scope_kind = ?3, scope_id = ?4,
                 content_hash = ?6 WHERE id = ?5 AND status = 'pending'",
            params![
                title,
                body,
                enum_name(scope_kind),
                scope_id,
                candidate_id,
                content_hash
            ],
        )
        .map_err(internal)?;
    if updated == 0 {
        return Err(MemoryProtocolError::NotFound(format!(
            "Pending candidate {candidate_id} not found"
        )));
    }
    get_candidate(conn, candidate_id)
}

pub fn dismiss_candidate(
    conn: &mut Connection,
    candidate_id: &str,
) -> Result<(), MemoryProtocolError> {
    ownership::require_unowned(conn, candidate_id)?;
    let rows = conn
        .execute(
            "UPDATE memory_candidates SET status = 'dismissed', reviewed_at = ?1 WHERE id = ?2 AND status = 'pending'",
            params![Utc::now().timestamp(), candidate_id],
        )
        .map_err(internal)?;
    if rows == 0 {
        return Err(MemoryProtocolError::NotFound(format!(
            "Pending candidate {candidate_id} not found"
        )));
    }
    Ok(())
}

pub fn get_candidate(
    conn: &Connection,
    candidate_id: &str,
) -> Result<MemoryCandidateRecord, MemoryProtocolError> {
    let not_found = || MemoryProtocolError::NotFound(format!("Candidate {candidate_id} not found"));
    conn.query_row(
        &format!("{CANDIDATE_SELECT} WHERE id = ?1"),
        params![candidate_id],
        map_candidate_row,
    )
    .optional()
    // An unreadable row is treated as absent, the same as it is in lists.
    .or_else(|error| match error {
        rusqlite::Error::FromSqlConversionFailure(..) => Ok(None),
        other => Err(internal(other)),
    })?
    .ok_or_else(not_found)
}
