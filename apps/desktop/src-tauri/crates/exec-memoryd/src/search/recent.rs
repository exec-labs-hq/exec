//! Scoped recent-memory fallback used only when a caller supplies no query text.

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::responses::MemorySearchPage;
use exec_memory_protocol::types::{MemorySearchResultItem, MemoryStatus};
use rusqlite::{params_from_iter, types::Value, Connection};

use super::metadata::{empty_page, known_labels, selected_project};
use super::plan::{scope_clause, status_name};
use crate::db::queries_memory::parse_scope;
use crate::db::queries_memory_state::split_labels;

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}

pub fn page(
    conn: &Connection,
    project_id: Option<&str>,
    include_global: bool,
    status: MemoryStatus,
    limit: usize,
) -> Result<MemorySearchPage, MemoryProtocolError> {
    let mut values = vec![Value::Text(status_name(status).to_string())];
    let Some(scope) = scope_clause("m.", project_id, include_global, &mut values) else {
        return empty_page(conn, project_id, include_global, status);
    };
    values.push(Value::Integer((limit + 1) as i64));
    let sql = format!(
        "SELECT m.id, m.scope_kind, m.scope_id,
                CASE WHEN m.scope_kind = 'project' THEN COALESCE(p.display_name, 'Unnamed project') END,
                m.title, m.body, m.labels, m.applies_when, m.updated_at
         FROM memories m LEFT JOIN memory_projects p ON p.project_id = m.scope_id
         WHERE m.status = ? AND {scope}
         ORDER BY m.updated_at DESC, m.id DESC LIMIT ?"
    );
    let mut statement = conn.prepare(&sql).map_err(internal)?;
    let mut results = statement
        .query_map(params_from_iter(values), map_result)
        .map_err(internal)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(internal)?;
    let truncated = results.len() > limit;
    if truncated {
        results.truncate(limit);
    }
    Ok(MemorySearchPage {
        total_matches: results.len(),
        results,
        next_cursor: None,
        truncated,
        refine_hint: None,
        known_labels: known_labels(conn, project_id, include_global, status)?,
        reranked: false,
        project: selected_project(conn, project_id)?,
    })
}

fn map_result(row: &rusqlite::Row) -> rusqlite::Result<MemorySearchResultItem> {
    let scope: String = row.get(1)?;
    let labels: String = row.get(6)?;
    Ok(MemorySearchResultItem {
        memory_id: row.get(0)?,
        scope: parse_scope(&scope),
        scope_id: row.get(2)?,
        project_name: row.get(3)?,
        title: row.get(4)?,
        body: row.get(5)?,
        labels: split_labels(&labels),
        applies_when: row.get(7)?,
        why_matched: vec!["recent".into()],
        updated_at: row.get(8)?,
        score: 0.5,
    })
}
