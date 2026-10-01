//! Candidate proposal and review queries for memory.db.

mod approval;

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

pub(crate) fn map_candidate_row(row: &Row) -> rusqlite::Result<MemoryCandidateRecord> {
    let scope: String = row.get(1)?;
    let labels: String = row.get(5)?;
    let refs: String = row.get(7)?;
    let status: String = row.get(8)?;
    let origin: String = row.get(9)?;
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
        origin: if origin == "scan" {
            CandidateOrigin::Scan
        } else {
            // Development rows predate the T10 `scan` origin and remain reviewable.
            CandidateOrigin::Legacy
        },
        confidence: row.get(10)?,
        created_at: row.get(11)?,
        reviewed_at: row.get(12)?,
        source_trajectory_id: row.get(13)?,
        relation: match row.get::<_, Option<String>>(14)?.as_deref() {
            Some("new") => Some(CandidateRelation::New),
            Some("adds_detail") => Some(CandidateRelation::AddsDetail),
            Some("replaces") => Some(CandidateRelation::Replaces),
            Some("possible_duplicate") => Some(CandidateRelation::PossibleDuplicate),
            _ => None,
        },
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
    let updated = conn
        .execute(
            "UPDATE memory_candidates SET title = ?1, body = ?2, scope_kind = ?3, scope_id = ?4 WHERE id = ?5 AND status = 'pending'",
            params![title, body, enum_name(scope_kind), scope_id, candidate_id],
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
    conn.query_row(
        &format!("{CANDIDATE_SELECT} WHERE id = ?1"),
        params![candidate_id],
        map_candidate_row,
    )
    .optional()
    .map_err(internal)?
    .ok_or_else(|| MemoryProtocolError::NotFound(format!("Candidate {candidate_id} not found")))
}
