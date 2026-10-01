//! Project metadata used to scope and present local memory records.

use chrono::Utc;
use exec_memory_protocol::{errors::MemoryProtocolError, ProjectSummary};
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

const UNNAMED_PROJECT: &str = "Unnamed project";

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}

/// Derive a display name without resolving arbitrary project arguments during search.
pub fn display_name_from_workspace(workspace: Option<&str>) -> String {
    workspace
        .and_then(|raw| crate::scope::primary_repo_root_for_path(Path::new(raw)))
        .and_then(|root| {
            root.file_name()
                .map(|name| name.to_string_lossy().into_owned())
        })
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| UNNAMED_PROJECT.to_string())
}

/// Insert or refresh a project observed by a trusted session or ingest producer.
pub fn upsert_project(
    conn: &Connection,
    project_id: &str,
    display_name: &str,
) -> Result<(), MemoryProtocolError> {
    if project_id.trim().is_empty() {
        return Ok(());
    }
    conn.execute(
        "INSERT INTO memory_projects(project_id, display_name, last_seen_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(project_id) DO UPDATE SET
           display_name = CASE
             WHEN excluded.display_name != 'Unnamed project' THEN excluded.display_name
             ELSE memory_projects.display_name
           END,
           last_seen_at = excluded.last_seen_at",
        params![project_id, display_name, Utc::now().timestamp()],
    )
    .map_err(internal)?;
    Ok(())
}

/// Register a trusted historical repository ID without rewriting stored rows.
/// Existing alias-aware reads then present old and new records as one project.
pub fn observe_project(
    conn: &mut Connection,
    project_id: &str,
    display_name: &str,
    legacy_scope_id: Option<&str>,
) -> Result<(), MemoryProtocolError> {
    let tx = conn.transaction().map_err(internal)?;
    if let Some(legacy) = legacy_scope_id.filter(|id| !id.trim().is_empty()) {
        if !crate::scope::is_opaque_project_scope(project_id) || legacy == project_id {
            return Err(MemoryProtocolError::InvalidRequest(
                "Invalid project scope alias".into(),
            ));
        }
        if crate::scope::resolve_memory_scope(legacy).is_some_and(|id| id != project_id) {
            return Err(MemoryProtocolError::InvalidRequest(
                "Project scope alias does not match its repository".into(),
            ));
        }
        let existing: Option<String> = tx
            .query_row(
                "SELECT canonical_scope_id FROM memory_scope_aliases WHERE legacy_scope_id = ?1",
                [legacy],
                |row| row.get(0),
            )
            .optional()
            .map_err(internal)?;
        if existing.as_deref().is_some_and(|id| id != project_id) {
            return Err(MemoryProtocolError::InvalidRequest(
                "Project scope alias conflicts with an existing project".into(),
            ));
        }
        tx.execute(
            "INSERT OR IGNORE INTO memory_scope_aliases (legacy_scope_id, canonical_scope_id, created_at)
             VALUES (?1, ?2, ?3)",
            params![legacy, project_id, Utc::now().timestamp()],
        )
        .map_err(internal)?;
    }
    upsert_project(&tx, project_id, display_name)?;
    tx.commit().map_err(internal)
}

/// Resolve only an already-observed id or exact display name. Unknown input narrows to none.
pub fn resolve_known_project(
    conn: &Connection,
    project: &str,
) -> Result<Option<String>, MemoryProtocolError> {
    let project = project.trim();
    if project.is_empty() {
        return Ok(None);
    }
    let mut statement = conn
        .prepare(
            "SELECT project_id FROM memory_projects
             WHERE project_id = ?1 OR display_name = ?1 COLLATE NOCASE
             ORDER BY project_id ASC",
        )
        .map_err(internal)?;
    let ids = statement
        .query_map(params![project], |row| row.get::<_, String>(0))
        .map_err(internal)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(internal)?;
    match ids.as_slice() {
        [] => Ok(None),
        [id] => Ok(Some(id.clone())),
        _ => Err(MemoryProtocolError::InvalidRequest(
            "Project name matches more than one memory project".into(),
        )),
    }
}

pub fn list_projects(conn: &Connection) -> Result<Vec<ProjectSummary>, MemoryProtocolError> {
    let mut statement = conn
        .prepare(
            "WITH raw_ids(project_id) AS (
                SELECT project_id FROM memory_projects
                UNION SELECT scope_id FROM memories WHERE scope_kind = 'project' AND scope_id IS NOT NULL
                UNION SELECT scope_id FROM memory_candidates WHERE scope_kind = 'project' AND scope_id IS NOT NULL
                UNION SELECT project_id FROM trajectories WHERE project_id IS NOT NULL
             ), ids(project_id) AS (
                SELECT DISTINCT COALESCE(a.canonical_scope_id, raw.project_id)
                FROM raw_ids raw LEFT JOIN memory_scope_aliases a ON a.legacy_scope_id = raw.project_id
             )
             SELECT ids.project_id,
                    COALESCE(p.display_name, 'Unnamed project'),
                    (SELECT COUNT(*) FROM memories m WHERE m.scope_kind = 'project' AND
                      (m.scope_id = ids.project_id OR m.scope_id IN (SELECT legacy_scope_id FROM memory_scope_aliases WHERE canonical_scope_id = ids.project_id))),
                    (SELECT COUNT(*) FROM memory_candidates c WHERE c.scope_kind = 'project' AND
                      (c.scope_id = ids.project_id OR c.scope_id IN (SELECT legacy_scope_id FROM memory_scope_aliases WHERE canonical_scope_id = ids.project_id))),
                    (SELECT COUNT(*) FROM trajectories t WHERE t.project_id = ids.project_id OR
                      t.project_id IN (SELECT legacy_scope_id FROM memory_scope_aliases WHERE canonical_scope_id = ids.project_id)),
                    0
             FROM ids
             LEFT JOIN memory_projects p ON p.project_id = ids.project_id
             ORDER BY lower(COALESCE(p.display_name, 'Unnamed project')), ids.project_id",
        )
        .map_err(internal)?;
    let projects = statement
        .query_map([], |row| {
            Ok(ProjectSummary {
                project_id: row.get(0)?,
                display_name: row.get(1)?,
                memory_count: row.get::<_, i64>(2)? as usize,
                candidate_count: row.get::<_, i64>(3)? as usize,
                trajectory_count: row.get::<_, i64>(4)? as usize,
                processing_count: row.get::<_, i64>(5)? as usize,
            })
        })
        .map_err(internal)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(internal)?;
    Ok(projects)
}
