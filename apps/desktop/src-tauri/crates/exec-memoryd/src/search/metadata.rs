//! Search response metadata derived from the same scoped memory set as the hits.

use exec_memory_protocol::responses::MemorySearchPage;
use exec_memory_protocol::{errors::MemoryProtocolError, MemoryStatus, ProjectSummary};
use rusqlite::{params_from_iter, types::Value, Connection};

use super::plan::{scope_clause, status_name};
use crate::db::queries_memory_state::split_labels;

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}

pub fn known_labels(
    conn: &Connection,
    project_id: Option<&str>,
    include_global: bool,
    status: MemoryStatus,
) -> Result<Vec<String>, MemoryProtocolError> {
    let mut values = vec![Value::Text(status_name(status).to_string())];
    let Some(scope) = scope_clause("m.", project_id, include_global, &mut values) else {
        return Ok(Vec::new());
    };
    let sql = format!("SELECT m.labels FROM memories m WHERE m.status = ? AND {scope}");
    let mut statement = conn.prepare(&sql).map_err(internal)?;
    let mut labels = statement
        .query_map(params_from_iter(values), |row| row.get::<_, String>(0))
        .map_err(internal)?
        .filter_map(Result::ok)
        .flat_map(|labels| split_labels(&labels))
        .collect::<Vec<_>>();
    labels.sort();
    labels.dedup();
    labels.truncate(50);
    Ok(labels)
}

pub fn selected_project(
    conn: &Connection,
    project_id: Option<&str>,
) -> Result<Option<ProjectSummary>, MemoryProtocolError> {
    let Some(project_id) = project_id else {
        return Ok(None);
    };
    crate::projects::list_projects(conn).map(|projects| {
        projects
            .into_iter()
            .find(|project| project.project_id == project_id)
    })
}

pub fn empty_page(
    conn: &Connection,
    project_id: Option<&str>,
    include_global: bool,
    status: MemoryStatus,
) -> Result<MemorySearchPage, MemoryProtocolError> {
    Ok(MemorySearchPage {
        results: Vec::new(),
        next_cursor: None,
        truncated: false,
        total_matches: 0,
        refine_hint: None,
        known_labels: known_labels(conn, project_id, include_global, status)?,
        reranked: false,
        project: selected_project(conn, project_id)?,
    })
}
