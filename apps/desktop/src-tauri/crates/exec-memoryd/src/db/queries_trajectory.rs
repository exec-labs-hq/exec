//! Trajectory and trajectory event queries for memory.db.

mod mapper;
mod summary;

use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::types::*;

use mapper::{map_trajectory_row, normalize_ts_ms};

#[allow(clippy::too_many_arguments)]
pub fn insert_or_get_trajectory(
    conn: &mut Connection,
    os_user_namespace: &str,
    harness_id: &str,
    native_session_id: &str,
    project_id: Option<&str>,
    workspace_path_hash: &str,
    started_at: i64,
    coverage: &str,
    title: &str,
) -> Result<TrajectoryRecord, MemoryProtocolError> {
    let existing = conn
        .query_row(
            "SELECT t.id, t.os_user_namespace, t.harness_id, t.native_session_id, t.project_id, t.workspace_path_hash, t.started_at, t.ended_at, t.outcome, t.coverage, t.title, t.scan_points, t.judgement_json, t.judged_at,
                    COALESCE((SELECT COUNT(e.id) FROM trajectory_events e WHERE e.trajectory_id = t.id AND e.is_active = 1 AND (e.content_redacted IS NOT NULL OR e.tool_name IS NOT NULL)), 0) AS visible_event_count
             FROM trajectories t WHERE t.os_user_namespace = ?1 AND t.harness_id = ?2 AND t.native_session_id = ?3",
            params![os_user_namespace, harness_id, native_session_id],
            map_trajectory_row,
        )
        .optional()
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    if let Some(record) = existing {
        return Ok(record);
    }

    let id = format!("traj_{}", uuid::Uuid::new_v4());
    let normalized_started = normalize_ts_ms(started_at);
    let resolved = project_id.and_then(crate::scope::resolve_memory_scope);
    let final_pid = resolved.as_deref().or(project_id);
    if let (Some(orig), Some(canon)) = (project_id, &resolved) {
        if orig != canon {
            let _ = conn.execute(
                "INSERT OR IGNORE INTO memory_scope_aliases (legacy_scope_id, canonical_scope_id, created_at) VALUES (?1, ?2, ?3)",
                params![orig, canon, chrono::Utc::now().timestamp()],
            );
        }
    }
    conn.execute(
        "INSERT INTO trajectories (id, os_user_namespace, harness_id, native_session_id, project_id, workspace_path_hash, started_at, ended_at, outcome, coverage, title)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, 'unknown', ?8, ?9)",
        params![id, os_user_namespace, harness_id, native_session_id, final_pid, workspace_path_hash, normalized_started, coverage, title],
    )
    .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    get_trajectory(conn, &id)
}

pub fn update_trajectory_outcome(
    conn: &mut Connection,
    trajectory_id: &str,
    outcome: &str,
    ended_at: i64,
) -> Result<(), MemoryProtocolError> {
    let normalized_ended = normalize_ts_ms(ended_at);
    let rows = conn
        .execute(
            "UPDATE trajectories SET outcome = ?1, ended_at = ?2 WHERE id = ?3",
            params![outcome, normalized_ended, trajectory_id],
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    if rows == 0 {
        return Err(MemoryProtocolError::NotFound(format!(
            "Trajectory {trajectory_id} not found"
        )));
    }
    Ok(())
}

pub fn get_trajectory(
    conn: &Connection,
    trajectory_id: &str,
) -> Result<TrajectoryRecord, MemoryProtocolError> {
    conn.query_row(
        "SELECT t.id, t.os_user_namespace, t.harness_id, t.native_session_id, t.project_id, t.workspace_path_hash, t.started_at, t.ended_at, t.outcome, t.coverage, t.title, t.scan_points, t.judgement_json, t.judged_at,
                COALESCE((SELECT COUNT(e.id) FROM trajectory_events e WHERE e.trajectory_id = t.id AND e.is_active = 1 AND (e.content_redacted IS NOT NULL OR e.tool_name IS NOT NULL)), 0) AS visible_event_count
         FROM trajectories t WHERE t.id = ?1",
        params![trajectory_id],
        map_trajectory_row,
    )
    .optional()
    .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?
    .ok_or_else(|| MemoryProtocolError::NotFound(format!("Trajectory {trajectory_id} not found")))
    .and_then(|mut record| {
        summary::attach_summaries(conn, std::slice::from_mut(&mut record))?;
        Ok(record)
    })
}

pub fn list_trajectories(
    conn: &Connection,
    project_id: Option<&str>,
    harness_id: Option<&str>,
    outcome: Option<&str>,
    limit: usize,
    cursor: Option<&str>,
) -> Result<(Vec<TrajectoryRecord>, Option<String>), MemoryProtocolError> {
    let mut sql = "SELECT t.id, t.os_user_namespace, t.harness_id, t.native_session_id, t.project_id, t.workspace_path_hash, t.started_at, t.ended_at, t.outcome, t.coverage, t.title, t.scan_points, t.judgement_json, t.judged_at,
                   COALESCE((SELECT COUNT(e.id) FROM trajectory_events e WHERE e.trajectory_id = t.id AND e.is_active = 1 AND (e.content_redacted IS NOT NULL OR e.tool_name IS NOT NULL)), 0) AS visible_event_count
            FROM trajectories t WHERE 1=1".to_string();
    let mut params_vec: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

    if let Some(pid) = project_id {
        let canon = crate::scope::resolve_memory_scope(pid).unwrap_or_else(|| pid.to_string());
        sql.push_str(" AND (t.project_id = ? OR t.project_id IN (SELECT legacy_scope_id FROM memory_scope_aliases WHERE canonical_scope_id = ?))");
        params_vec.push(Box::new(canon.clone()));
        params_vec.push(Box::new(canon));
    }
    if let Some(hid) = harness_id {
        sql.push_str(" AND t.harness_id = ?");
        params_vec.push(Box::new(hid.to_string()));
    }
    if let Some(oc) = outcome {
        sql.push_str(" AND t.outcome = ?");
        params_vec.push(Box::new(oc.to_string()));
    }

    if let Some(c_str) = cursor {
        if let Some((ts_str, id_str)) = c_str.split_once(':') {
            if let Ok(ts) = ts_str.parse::<i64>() {
                sql.push_str(" AND (t.started_at < ? OR (t.started_at = ? AND t.id < ?))");
                params_vec.push(Box::new(ts));
                params_vec.push(Box::new(ts));
                params_vec.push(Box::new(id_str.to_string()));
            }
        }
    }

    sql.push_str(" ORDER BY t.started_at DESC, t.id DESC LIMIT ?");
    params_vec.push(Box::new((limit as i64) + 1));

    let param_refs: Vec<&dyn rusqlite::ToSql> = params_vec.iter().map(|p| p.as_ref()).collect();
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
    let rows = stmt
        .query_map(param_refs.as_slice(), map_trajectory_row)
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    let mut result = Vec::new();
    for r in rows {
        result.push(r.map_err(|e| MemoryProtocolError::Internal(e.to_string()))?);
    }

    let next_cursor = if result.len() > limit {
        result.truncate(limit);
        result
            .last()
            .map(|last| format!("{}:{}", last.started_at, last.id))
    } else {
        None
    };
    summary::attach_summaries(conn, &mut result)?;

    Ok((result, next_cursor))
}

#[allow(clippy::too_many_arguments)]
pub fn insert_trajectory_event(
    conn: &mut Connection,
    trajectory_id: &str,
    logical_key: &str,
    revision_hash: &str,
    sequence: u32,
    occurred_at: i64,
    event_kind: &str,
    role: Option<&str>,
    tool_name: Option<&str>,
    content_redacted: Option<&str>,
    metadata_json: Option<&str>,
    content_hash: &str,
    truncated: bool,
    is_active: bool,
) -> Result<String, MemoryProtocolError> {
    let event_id = format!("ev_{}", uuid::Uuid::new_v4());
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    tx.execute(
        "UPDATE trajectory_events SET is_active = 0 WHERE trajectory_id = ?1 AND logical_key = ?2 AND revision_hash != ?3",
        params![trajectory_id, logical_key, revision_hash],
    )
    .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    tx.execute(
        "INSERT INTO trajectory_events (id, trajectory_id, logical_key, revision_hash, sequence, occurred_at, event_kind, role, tool_name, content_redacted, metadata_json, content_hash, truncated, is_active)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
        params![
            event_id,
            trajectory_id,
            logical_key,
            revision_hash,
            sequence as i64,
            occurred_at,
            event_kind,
            role,
            tool_name,
            content_redacted,
            metadata_json,
            content_hash,
            if truncated { 1 } else { 0 },
            if is_active { 1 } else { 0 },
        ],
    )
    .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    if let Some(content) = content_redacted {
        let title = tool_name.unwrap_or(event_kind);
        tx.execute(
            "INSERT INTO trajectory_fts (trajectory_id, event_id, title, content_text) VALUES (?1, ?2, ?3, ?4)",
            params![trajectory_id, event_id, title, content],
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
    }

    tx.commit()
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
    Ok(event_id)
}

pub fn get_trajectory_events(
    conn: &Connection,
    trajectory_id: &str,
) -> Result<Vec<TrajectoryEventRecord>, MemoryProtocolError> {
    let mut stmt = conn
        .prepare(
            "SELECT id, trajectory_id, logical_key, sequence, occurred_at, event_kind, role, tool_name, content_redacted, truncated, story_role, story_role_source
             FROM trajectory_events WHERE trajectory_id = ?1 AND is_active = 1 ORDER BY sequence ASC",
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    let rows = stmt
        .query_map(params![trajectory_id], |row| {
            let seq_i64: i64 = row.get(3)?;
            let trunc_int: i64 = row.get(9)?;
            let occurred_raw: i64 = row.get(4)?;
            Ok(TrajectoryEventRecord {
                id: row.get(0)?,
                trajectory_id: row.get(1)?,
                logical_key: row.get(2)?,
                sequence: seq_i64 as u32,
                occurred_at: normalize_ts_ms(occurred_raw),
                event_kind: row.get(5)?,
                role: row.get(6)?,
                tool_name: row.get(7)?,
                content_redacted: row.get(8)?,
                result_summary: None,
                outcome: None,
                truncated: trunc_int == 1,
                story_role: row.get(10)?,
                story_role_source: row.get(11)?,
            })
        })
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    let mut result = Vec::new();
    for r in rows {
        result.push(r.map_err(|e| MemoryProtocolError::Internal(e.to_string()))?);
    }
    Ok(result)
}
