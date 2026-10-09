//! Scoped candidate-list queries, kept separate from candidate mutations.

use exec_memory_protocol::{
    errors::MemoryProtocolError, responses::CandidatePage, CandidateStatus, MemoryCandidateRecord,
};
use rusqlite::{params_from_iter, types::Value, Connection};

use super::queries_candidate::{map_listed_candidate, CANDIDATE_SELECT};

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}

pub fn list_candidates_for_project(
    conn: &Connection,
    status: Option<CandidateStatus>,
    project_id: Option<&str>,
    limit: usize,
) -> Result<Vec<MemoryCandidateRecord>, MemoryProtocolError> {
    Ok(list_candidate_page_for_project(conn, status, project_id, limit, None)?.candidates)
}

pub fn list_candidate_page_for_project(
    conn: &Connection,
    status: Option<CandidateStatus>,
    project_id: Option<&str>,
    limit: usize,
    cursor: Option<&str>,
) -> Result<CandidatePage, MemoryProtocolError> {
    let status = match status {
        Some(CandidateStatus::Approved) => "approved",
        Some(CandidateStatus::Dismissed) => "dismissed",
        _ => "pending",
    };
    let mut values = vec![Value::Text(status.to_string())];
    let scope = project_id.map(|project_id| {
        let canonical = crate::scope::resolve_memory_scope(project_id)
            .unwrap_or_else(|| project_id.to_string());
        values.push(Value::Text(canonical));
        " AND (scope_kind IN ('user_global','userglobal') OR (scope_kind='project' AND scope_id=?))"
    });
    let cursor = cursor
        .map(|cursor| {
            if cursor.len() > 1024 {
                return Err(MemoryProtocolError::InvalidRequest(
                    "Invalid candidate-list cursor".into(),
                ));
            }
            let (created_at, id) = cursor.rsplit_once(':').ok_or_else(|| {
                MemoryProtocolError::InvalidRequest("Invalid candidate-list cursor".into())
            })?;
            if id.is_empty() {
                return Err(MemoryProtocolError::InvalidRequest(
                    "Invalid candidate-list cursor".into(),
                ));
            }
            let created_at = created_at.parse::<i64>().map_err(|_| {
                MemoryProtocolError::InvalidRequest("Invalid candidate-list cursor".into())
            })?;
            Ok((created_at, id))
        })
        .transpose()?;
    let cursor_clause = if let Some((created_at, id)) = cursor {
        values.extend([
            Value::Integer(created_at),
            Value::Integer(created_at),
            Value::Text(id.to_string()),
        ]);
        " AND (created_at < ? OR (created_at = ? AND id < ?))"
    } else {
        ""
    };
    let bounded_limit = limit.clamp(1, 100);
    values.push(Value::Integer((bounded_limit + 1) as i64));
    let sql = format!(
        "{CANDIDATE_SELECT} WHERE status = ?{}{cursor_clause} ORDER BY created_at DESC, id DESC LIMIT ?",
        scope.unwrap_or("")
    );
    let mut statement = conn.prepare(&sql).map_err(internal)?;
    let mut listed = statement
        .query_map(params_from_iter(values), map_listed_candidate)
        .map_err(internal)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(internal)?;
    // The page boundary follows the stored rows, including any left out as unreadable.
    let next_cursor = if listed.len() > bounded_limit {
        listed.truncate(bounded_limit);
        listed
            .last()
            .map(|row| format!("{}:{}", row.created_at, row.id))
    } else {
        None
    };
    Ok(CandidatePage {
        candidates: listed.into_iter().filter_map(|row| row.record).collect(),
        next_cursor,
    })
}
