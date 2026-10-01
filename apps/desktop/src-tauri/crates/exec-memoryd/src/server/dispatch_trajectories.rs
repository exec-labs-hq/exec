//! Trajectory operation dispatch for exec-memoryd.

use std::sync::Arc;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::requests::MemoryOp;
use exec_memory_protocol::responses::*;
use exec_memory_protocol::MemoryMutationAuthority;
use rusqlite::{params, OptionalExtension};

use crate::db::queries_trajectory::*;
use crate::db::DbHandle;

pub async fn dispatch_trajectory_op(
    db: &Arc<DbHandle>,
    op: MemoryOp,
) -> Result<MemoryResult, MemoryProtocolError> {
    match op {
        MemoryOp::ListTrajectories {
            project_id,
            harness_id,
            outcome,
            limit,
            cursor,
        } => {
            let lim = limit.unwrap_or(20);
            let (trajectories, next_cursor) = db
                .with_read(move |conn| {
                    list_trajectories(
                        conn,
                        project_id.as_deref(),
                        harness_id.as_deref(),
                        outcome.as_deref(),
                        lim,
                        cursor.as_deref(),
                    )
                })
                .await?;
            Ok(MemoryResult::ListTrajectories(TrajectoryPage {
                trajectories,
                next_cursor,
            }))
        }
        MemoryOp::GetTrajectory { trajectory_id } => {
            let traj_id = trajectory_id.clone();
            let (trajectory, events) = db
                .with_read(move |conn| {
                    let t = get_trajectory(conn, &traj_id)?;
                    let evs = get_trajectory_events(conn, &traj_id)?;
                    Ok((t, evs))
                })
                .await?;
            Ok(MemoryResult::GetTrajectory(TrajectoryDetail {
                trajectory,
                events,
            }))
        }
        MemoryOp::UpdateTrajectoryOutcome {
            trajectory_id,
            session_id,
            outcome,
            summary,
            authority,
        } => {
            let tid = db
                .with_write(move |conn| {
                    let now = chrono::Utc::now().timestamp();
                    let target_id = resolve_outcome_target(
                        conn,
                        trajectory_id.as_deref(),
                        session_id.as_deref(),
                        &authority,
                    )?;

                    let rows = conn
                        .execute(
                            "UPDATE trajectories SET outcome = ?1, ended_at = ?2 WHERE id = ?3",
                            params![outcome, now, target_id],
                        )
                        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

                    if rows == 0 {
                        if !matches!(authority, MemoryMutationAuthority::Person) {
                            return Err(MemoryProtocolError::Unauthorized(
                                "Trajectory is outside the bound project".into(),
                            ));
                        }
                        let _ = conn.execute(
                            "INSERT OR IGNORE INTO trajectories (id, os_user_namespace, harness_id, native_session_id, project_id, workspace_path_hash, started_at, ended_at, outcome, coverage, title)
                             VALUES (?1, 'user', 'mcp', ?2, NULL, 'default', ?3, ?3, ?4, 'complete', ?5)",
                            params![
                                target_id,
                                session_id.as_deref().unwrap_or(&target_id),
                                now,
                                outcome,
                                summary.as_deref().unwrap_or("MCP recorded outcome")
                            ],
                        );
                    }
                    Ok(target_id)
                })
                .await?;
            Ok(MemoryResult::UpdateTrajectoryOutcome { trajectory_id: tid })
        }
        _ => Err(MemoryProtocolError::InvalidRequest(
            "Unsupported trajectory operation".into(),
        )),
    }
}

fn resolve_outcome_target(
    conn: &rusqlite::Connection,
    trajectory_id: Option<&str>,
    session_id: Option<&str>,
    authority: &MemoryMutationAuthority,
) -> Result<String, MemoryProtocolError> {
    match authority {
        MemoryMutationAuthority::Person => resolve_person_target(conn, trajectory_id, session_id),
        MemoryMutationAuthority::BoundProject { project_id } => {
            resolve_project_target(conn, trajectory_id, session_id, project_id)
        }
    }
}

fn resolve_person_target(
    conn: &rusqlite::Connection,
    trajectory_id: Option<&str>,
    session_id: Option<&str>,
) -> Result<String, MemoryProtocolError> {
    if let Some(id) = trajectory_id {
        return Ok(id.to_owned());
    }
    let session_id = required_session_id(session_id)?;
    let found: Option<String> = conn
        .query_row(
            "SELECT id FROM trajectories WHERE native_session_id = ?1 ORDER BY started_at DESC LIMIT 1",
            [session_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(internal)?;
    Ok(found.unwrap_or_else(|| format!("traj_{}", uuid::Uuid::new_v4())))
}

fn resolve_project_target(
    conn: &rusqlite::Connection,
    trajectory_id: Option<&str>,
    session_id: Option<&str>,
    project_id: &str,
) -> Result<String, MemoryProtocolError> {
    let project_id = canonical_project_id(project_id)?;
    let (sql, subject) = if let Some(trajectory_id) = trajectory_id {
        (
            "SELECT id FROM trajectories WHERE id = ?1 AND (project_id = ?2
             OR project_id IN (SELECT legacy_scope_id FROM memory_scope_aliases WHERE canonical_scope_id = ?2)
             OR project_id IN (SELECT canonical_scope_id FROM memory_scope_aliases WHERE legacy_scope_id = ?2))",
            trajectory_id,
        )
    } else {
        (
            "SELECT id FROM trajectories WHERE native_session_id = ?1 AND (project_id = ?2
             OR project_id IN (SELECT legacy_scope_id FROM memory_scope_aliases WHERE canonical_scope_id = ?2)
             OR project_id IN (SELECT canonical_scope_id FROM memory_scope_aliases WHERE legacy_scope_id = ?2))
             ORDER BY started_at DESC LIMIT 1",
            required_session_id(session_id)?,
        )
    };
    conn.query_row(sql, params![subject, project_id], |row| row.get(0))
        .optional()
        .map_err(internal)?
        .ok_or_else(|| {
            MemoryProtocolError::Unauthorized("Trajectory is outside the bound project".into())
        })
}

fn required_session_id(session_id: Option<&str>) -> Result<&str, MemoryProtocolError> {
    session_id.filter(|value| !value.is_empty()).ok_or_else(|| {
        MemoryProtocolError::InvalidRequest("Missing trajectory_id or session_id".into())
    })
}

fn canonical_project_id(project_id: &str) -> Result<String, MemoryProtocolError> {
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err(MemoryProtocolError::InvalidRequest(
            "Missing bound project".into(),
        ));
    }
    Ok(crate::scope::resolve_memory_scope(project_id).unwrap_or_else(|| project_id.into()))
}

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}
