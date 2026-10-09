//! Project metadata used to scope and present local memory records.

use chrono::Utc;
use exec_memory_protocol::{errors::MemoryProtocolError, ProjectSummary};
use rusqlite::{params, Connection};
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

/// Observe identity only. Local-only development aliases are intentionally retired.
pub fn observe_project(
    conn: &mut Connection,
    project_id: &str,
    display_name: &str,
    _legacy_scope_id: Option<&str>,
) -> Result<(), MemoryProtocolError> {
    upsert_project(conn, project_id, display_name)
}

/// Register only a checkout independently revalidated against its origin identity.
pub fn register_project_root(
    conn: &Connection,
    project_id: &str,
    root_path: &str,
) -> Result<(), MemoryProtocolError> {
    let root =
        crate::scope::validated_checkout(project_id, Path::new(root_path)).ok_or_else(|| {
            MemoryProtocolError::Unauthorized("Project checkout does not match its identity".into())
        })?;
    conn.execute("INSERT INTO memory_project_roots(project_id,root_path,last_seen_at)
        VALUES(?1,?2,?3) ON CONFLICT(project_id,root_path) DO UPDATE SET last_seen_at=excluded.last_seen_at",
        params![project_id,root.to_string_lossy(),Utc::now().timestamp()]).map_err(internal)?;
    Ok(())
}

/// Newest usable root first; a disappeared or repurposed checkout is excluded.
pub fn known_roots(
    conn: &Connection,
    project_id: &str,
) -> Result<Vec<String>, MemoryProtocolError> {
    let mut query = conn
        .prepare(
            "SELECT root_path FROM memory_project_roots WHERE project_id=?1
        ORDER BY last_seen_at DESC, root_path ASC",
        )
        .map_err(internal)?;
    let roots = query
        .query_map([project_id], |row| row.get::<_, String>(0))
        .map_err(internal)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(internal)?;
    Ok(roots
        .into_iter()
        .filter(|root| crate::scope::validated_checkout(project_id, Path::new(root)).is_some())
        .collect())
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
    let mut query=conn.prepare("WITH ids(project_id) AS (
        SELECT project_id FROM memory_projects UNION SELECT scope_id FROM memory_candidates
        WHERE scope_kind='project' AND scope_id IS NOT NULL UNION SELECT project_id FROM trajectories WHERE project_id IS NOT NULL)
        SELECT ids.project_id, COALESCE(p.display_name,'Unnamed project'),
        (SELECT COUNT(*) FROM memory_candidates c WHERE c.scope_kind='project' AND c.scope_id=ids.project_id),
        (SELECT COUNT(*) FROM trajectories t WHERE t.project_id=ids.project_id)
        FROM ids LEFT JOIN memory_projects p ON p.project_id=ids.project_id
        ORDER BY lower(COALESCE(p.display_name,'Unnamed project')),ids.project_id").map_err(internal)?;
    let mut projects = query
        .query_map([], |row| {
            Ok(ProjectSummary {
                project_id: row.get(0)?,
                display_name: row.get(1)?,
                memory_count: 0,
                candidate_count: row.get::<_, i64>(2)? as usize,
                trajectory_count: row.get::<_, i64>(3)? as usize,
                processing_count: 0,
            })
        })
        .map_err(internal)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(internal)?;
    for project in &mut projects {
        project.memory_count =
            crate::db::note_access::all_records(conn, Some(&project.project_id), None, false)?
                .len();
    }
    Ok(projects)
}
