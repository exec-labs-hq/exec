//! Metadata from validated notes and runtime project names.
use exec_memory_protocol::responses::MemorySearchPage;
use exec_memory_protocol::{MemoryProtocolError, MemoryStatus, ProjectSummary};
use rusqlite::{Connection, OptionalExtension};
pub fn known_labels(
    conn: &Connection,
    project_id: Option<&str>,
    include_global: bool,
    status: MemoryStatus,
) -> Result<Vec<String>, MemoryProtocolError> {
    let mut labels = super::lexical::documents(
        conn,
        &super::searcher::SearchOptions {
            project_id,
            include_global,
            status: Some(status),
            ..Default::default()
        },
    )?
    .into_iter()
    .flat_map(|doc| doc.memory.labels)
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
    let Some(id) = project_id else {
        return Ok(None);
    };
    conn.query_row(
        "SELECT project_id,display_name,
        (SELECT COUNT(*) FROM memory_candidates WHERE scope_kind='project' AND scope_id=?1),
        (SELECT COUNT(*) FROM trajectories WHERE project_id=?1)
        FROM memory_projects WHERE project_id=?1",
        [id],
        |row| {
            Ok(ProjectSummary {
                project_id: row.get(0)?,
                display_name: row.get(1)?,
                memory_count: 0,
                candidate_count: row.get(2)?,
                trajectory_count: row.get(3)?,
                processing_count: 0,
            })
        },
    )
    .optional()
    .map_err(|e| MemoryProtocolError::Internal(e.to_string()))
}
pub fn empty_page(
    conn: &Connection,
    project_id: Option<&str>,
    include_global: bool,
    status: MemoryStatus,
) -> Result<MemorySearchPage, MemoryProtocolError> {
    Ok(MemorySearchPage {
        results: vec![],
        next_cursor: None,
        truncated: false,
        total_matches: 0,
        refine_hint: None,
        known_labels: known_labels(conn, project_id, include_global, status)?,
        reranked: false,
        project: selected_project(conn, project_id)?,
    })
}
