//! Read model for the Processing view and curation controls.

use chrono::Utc;
use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::{
    LessonsToday, ProcessingCounts, ProcessingItem, ProcessingKind, ProcessingResult,
    ProcessingStage, ProcessingState, ProcessingStatus, WriterSummary,
};
use rusqlite::{params, Connection};

use super::queries_judgment::local_day;
use super::queries_settings::get_settings;

const MAX_ITEMS: usize = 100;
const MAX_RECENT: usize = 20;

/// Mirrors the curation queue lease predicate without applying UI list limits.
pub fn has_runnable_curation_work(conn: &Connection) -> Result<bool, MemoryProtocolError> {
    let now = Utc::now().timestamp();
    let available = conn
        .query_row(
            "SELECT EXISTS(
                SELECT 1 FROM sync_queue
                WHERE work_kind = 'curate_trajectory'
                  AND status IN ('queued', 'blocked')
                  AND not_before <= ?1
            )",
            [now],
            |row| row.get::<_, i64>(0),
        )
        .map_err(internal)?;
    Ok(available != 0)
}

pub fn get_processing_status(
    conn: &Connection,
    project_id: Option<&str>,
) -> Result<ProcessingStatus, MemoryProtocolError> {
    let items = active_items(conn, project_id)?;
    let counts = active_counts(conn, project_id)?;
    let settings = get_settings(conn)?;
    let writer = settings
        .writer_route
        .candidates
        .first()
        .map(|candidate| WriterSummary {
            harness_id: candidate.harness_id.clone(),
            model: candidate.model_id.clone(),
        });
    let used = conn
        .query_row(
            "SELECT runs FROM writer_usage WHERE day = ?1",
            [local_day()],
            |row| row.get::<_, i64>(0),
        )
        .unwrap_or(0);
    Ok(ProcessingStatus {
        items,
        recent: recent_results(conn, project_id)?,
        counts,
        backlog_remaining: Some(backlog_remaining(conn, project_id)?),
        writer,
        lessons_today: Some(LessonsToday {
            used: used.max(0) as u32,
            limit: settings.lessons_per_day,
        }),
    })
}

fn active_counts(
    conn: &Connection,
    project_id: Option<&str>,
) -> Result<ProcessingCounts, MemoryProtocolError> {
    let (running, queued, blocked): (i64, i64, i64) = conn
        .query_row(
            "SELECT
                COALESCE(SUM(CASE WHEN q.status IN ('leased', 'running') THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN q.status IN ('queued', 'retry_wait') THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN q.status = 'blocked' THEN 1 ELSE 0 END), 0)
             FROM sync_queue q
             LEFT JOIN trajectories t ON q.subject_id = t.id
             WHERE q.status IN ('queued', 'retry_wait', 'leased', 'running', 'blocked')
               AND (?1 IS NULL OR (q.work_kind = 'curate_trajectory' AND
                    (t.project_id = ?1 OR t.project_id IN (SELECT legacy_scope_id FROM memory_scope_aliases WHERE canonical_scope_id = ?1))))",
            [project_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(internal)?;
    Ok(ProcessingCounts {
        running: running.max(0) as usize,
        queued: queued.max(0) as usize,
        blocked: blocked.max(0) as usize,
        failed: failed_count(conn, project_id)?,
    })
}

fn active_items(
    conn: &Connection,
    project_id: Option<&str>,
) -> Result<Vec<ProcessingItem>, MemoryProtocolError> {
    let mut sql = String::from(
        "SELECT q.id, q.work_kind, q.reason, q.status, q.stage, q.completed_units, q.total_units,
                COALESCE(q.blocked_reason, q.diagnostic_code), q.not_before, q.last_error_at, t.title, t.harness_id, t.project_id,
                s.harness_id, t.id
         FROM sync_queue q
         LEFT JOIN trajectories t ON q.subject_id = t.id
         LEFT JOIN sources s ON q.source_id = s.id
         WHERE q.status IN ('queued', 'retry_wait', 'leased', 'running', 'blocked', 'failed')",
    );
    let mut values = Vec::new();
    if let Some(project) = project_id {
        sql.push_str(" AND q.work_kind = 'curate_trajectory' AND (t.project_id = ?1 OR t.project_id IN (SELECT legacy_scope_id FROM memory_scope_aliases WHERE canonical_scope_id = ?1))");
        values.push(project);
    }
    sql.push_str(" ORDER BY CASE WHEN q.status IN ('failed', 'blocked') THEN 0 ELSE 1 END, q.priority DESC, q.updated_at DESC LIMIT ");
    sql.push_str(&MAX_ITEMS.to_string());
    let mut statement = conn.prepare(&sql).map_err(internal)?;
    let map = |row: &rusqlite::Row<'_>| {
        let work_kind: String = row.get(1)?;
        let status: String = row.get(3)?;
        let stage: Option<String> = row.get(4)?;
        let kind = match work_kind.as_str() {
            "curate_trajectory" => ProcessingKind::Chat,
            "reindex" => ProcessingKind::Index,
            _ => ProcessingKind::Source,
        };
        let title = match kind {
            ProcessingKind::Chat => row
                .get::<_, Option<String>>(10)?
                .unwrap_or_else(|| "Chat".into()),
            ProcessingKind::Source => row
                .get::<_, Option<String>>(13)?
                .map(|harness_id| {
                    exec_agent_sources::adapter_for(&harness_id)
                        .map(|adapter| adapter.display_name().to_string())
                        .unwrap_or(harness_id)
                })
                .unwrap_or_else(|| "Source sync".into()),
            ProcessingKind::Index => "Memory index".into(),
        };
        Ok(ProcessingItem {
            id: row.get(0)?,
            trajectory_id: row.get(14)?,
            kind,
            title,
            harness_id: row.get(11)?,
            project_id: row.get(12)?,
            state: match status.as_str() {
                "leased" | "running" => ProcessingState::Running,
                "blocked" => ProcessingState::Blocked,
                "failed" => ProcessingState::Failed,
                _ => ProcessingState::Queued,
            },
            stage: stage.map(|value| match value.as_str() {
                "l4" => ProcessingStage::Writing,
                "l5" => ProcessingStage::Comparing,
                _ => ProcessingStage::Checking,
            }),
            progress: match (row.get::<_, Option<i64>>(5)?, row.get::<_, Option<i64>>(6)?) {
                (Some(done), Some(total)) => Some(exec_memory_protocol::Progress {
                    done: done.max(0) as usize,
                    total: total.max(0) as usize,
                }),
                _ => None,
            },
            blocked_reason: row.get(7)?,
            next_try_at: row.get(8)?,
            last_error_at: row.get(9)?,
        })
    };
    let rows = if values.is_empty() {
        statement.query_map([], map)
    } else {
        statement.query_map(params![values[0]], map)
    }
    .map_err(internal)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(internal)
}

fn failed_count(conn: &Connection, project_id: Option<&str>) -> Result<usize, MemoryProtocolError> {
    let sql = if project_id.is_some() {
        "SELECT COUNT(*) FROM sync_queue q JOIN trajectories t ON q.subject_id = t.id
         WHERE q.work_kind = 'curate_trajectory' AND q.status = 'failed'
           AND (t.project_id = ?1 OR t.project_id IN (SELECT legacy_scope_id FROM memory_scope_aliases WHERE canonical_scope_id = ?1))"
    } else {
        "SELECT COUNT(*) FROM sync_queue WHERE status = 'failed'"
    };
    let count = match project_id {
        Some(project) => conn.query_row(sql, [project], |row| row.get::<_, i64>(0)),
        None => conn.query_row(sql, [], |row| row.get::<_, i64>(0)),
    }
    .map_err(internal)?;
    Ok(count.max(0) as usize)
}

fn recent_results(
    conn: &Connection,
    project_id: Option<&str>,
) -> Result<Vec<ProcessingResult>, MemoryProtocolError> {
    let sql = if project_id.is_some() {
        "SELECT q.id, COALESCE(t.title, q.reason), q.updated_at, q.result_json
         FROM sync_queue q JOIN trajectories t ON q.subject_id = t.id
         WHERE q.work_kind = 'curate_trajectory' AND q.status IN ('complete', 'completed')
           AND (t.project_id = ?1 OR t.project_id IN (SELECT legacy_scope_id FROM memory_scope_aliases WHERE canonical_scope_id = ?1))
         ORDER BY q.updated_at DESC LIMIT ?2"
    } else {
        "SELECT q.id, COALESCE(t.title, q.reason), q.updated_at, q.result_json
         FROM sync_queue q LEFT JOIN trajectories t ON q.subject_id = t.id
         WHERE q.work_kind = 'curate_trajectory' AND q.status IN ('complete', 'completed')
         ORDER BY q.updated_at DESC LIMIT ?1"
    };
    let mut statement = conn.prepare(sql).map_err(internal)?;
    let map = |row: &rusqlite::Row<'_>| {
        let result: Option<String> = row.get(3)?;
        let value = result
            .as_deref()
            .and_then(|json| serde_json::from_str::<serde_json::Value>(json).ok())
            .unwrap_or_default();
        let candidate = value
            .get("candidate_id")
            .and_then(serde_json::Value::as_str)
            .is_some();
        let outcome = value
            .pointer("/outcome/outcome")
            .and_then(serde_json::Value::as_str);
        let writer_result = value.get("lesson").is_some()
            && value.get("candidate_id").is_some()
            && value.get("outcome").is_some();
        Ok(ProcessingResult {
            id: row.get(0)?,
            title: row.get(1)?,
            finished_at: row.get(2)?,
            suggested: value
                .get("suggested")
                .and_then(|value| value.as_u64())
                .unwrap_or(u64::from(candidate)) as usize,
            already_known: value
                .get("already_known")
                .and_then(|value| value.as_bool())
                .unwrap_or(false)
                || outcome == Some("confirmed"),
            blocked_by_archive: value
                .get("blocked_by_archive")
                .and_then(|value| value.as_bool())
                .unwrap_or(false)
                || outcome == Some("blocked_archived"),
            nothing_reusable: value
                .get("nothing_reusable")
                .and_then(|value| value.as_bool())
                .unwrap_or(false)
                || (writer_result && !candidate && outcome.is_none()),
            gate_reason: value
                .get("gate_reason")
                .and_then(|value| value.as_str())
                .map(str::to_string),
        })
    };
    let rows = match project_id {
        Some(project) => statement.query_map(params![project, MAX_RECENT as i64], map),
        None => statement.query_map(params![MAX_RECENT as i64], map),
    }
    .map_err(internal)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(internal)
}

fn backlog_remaining(
    conn: &Connection,
    project_id: Option<&str>,
) -> Result<usize, MemoryProtocolError> {
    let sql = if project_id.is_some() {
        "SELECT COUNT(*) FROM trajectories WHERE last_event_at IS NOT NULL
         AND judged_fingerprint IS NULL AND (project_id = ?1 OR project_id IN (SELECT legacy_scope_id FROM memory_scope_aliases WHERE canonical_scope_id = ?1))"
    } else {
        "SELECT COUNT(*) FROM trajectories WHERE last_event_at IS NOT NULL AND judged_fingerprint IS NULL"
    };
    let count = match project_id {
        Some(project) => conn.query_row(sql, [project], |row| row.get::<_, i64>(0)),
        None => conn.query_row(sql, [], |row| row.get::<_, i64>(0)),
    }
    .map_err(internal)?;
    Ok(count.max(0) as usize)
}

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}
