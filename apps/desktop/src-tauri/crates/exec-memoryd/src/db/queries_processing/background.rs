//! Import and search-index work, which belongs to Exec rather than to one chat.
use exec_memory_protocol::{
    MemoryProtocolError, ProcessingItem, ProcessingKind, ProcessingState, Progress,
};
use rusqlite::Connection;

use super::{internal, MAX_ITEMS};

/// One current attempt per source or index job. Unfinished work wins over history;
/// otherwise the latest state change wins, so a newer completion hides older failures.
const CURRENT_BACKGROUND: &str = "WITH ranked AS (
    SELECT q.*, ROW_NUMBER() OVER (
        PARTITION BY CASE WHEN work_kind = 'reconcile_source' AND source_id IS NOT NULL
                          THEN 'source:' || source_id ELSE 'job:' || id END
        ORDER BY CASE WHEN status IN ('queued','retry_wait','leased','running','blocked') THEN 0 ELSE 1 END,
            updated_at DESC, created_at DESC, rowid DESC
    ) AS position FROM sync_queue q WHERE work_kind IN ('reconcile_source', 'reindex')
), current_work AS (
    SELECT * FROM ranked WHERE position = 1
        AND status IN ('queued','retry_wait','leased','running','blocked','failed')
) ";

pub(super) fn current_items(conn: &Connection) -> Result<Vec<ProcessingItem>, MemoryProtocolError> {
    let sql = format!(
        "{CURRENT_BACKGROUND} SELECT q.id, q.work_kind, q.status, q.completed_units, q.total_units,
                COALESCE(q.blocked_reason, q.diagnostic_code), q.not_before, q.last_error_at, s.harness_id
         FROM current_work q LEFT JOIN sources s ON q.source_id = s.id
         ORDER BY CASE WHEN q.status IN ('failed', 'blocked') THEN 0 ELSE 1 END,
                  q.priority DESC, q.updated_at DESC
         LIMIT {MAX_ITEMS}"
    );
    let mut statement = conn.prepare(&sql).map_err(internal)?;
    let rows = statement
        .query_map([], |row| {
            let kind = match row.get::<_, String>(1)?.as_str() {
                "reindex" => ProcessingKind::Index,
                _ => ProcessingKind::Source,
            };
            let harness_id: Option<String> = row.get(8)?;
            Ok(ProcessingItem {
                id: row.get(0)?,
                title: title(kind, harness_id.as_deref()),
                kind,
                harness_id,
                state: match row.get::<_, String>(2)?.as_str() {
                    "leased" | "running" => ProcessingState::Running,
                    "blocked" => ProcessingState::Blocked,
                    "failed" => ProcessingState::Failed,
                    _ => ProcessingState::Queued,
                },
                progress: match (row.get::<_, Option<i64>>(3)?, row.get::<_, Option<i64>>(4)?) {
                    (Some(done), Some(total)) => Some(Progress {
                        done: done.max(0) as usize,
                        total: total.max(0) as usize,
                    }),
                    _ => None,
                },
                blocked_reason: row.get(5)?,
                next_try_at: row.get(6)?,
                last_error_at: row.get(7)?,
            })
        })
        .map_err(internal)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(internal)
}

fn title(kind: ProcessingKind, harness_id: Option<&str>) -> String {
    match (kind, harness_id) {
        (ProcessingKind::Index, _) => "Memory index".into(),
        (ProcessingKind::Source, Some(harness)) => exec_agent_sources::adapter_for(harness)
            .map(|adapter| adapter.display_name().to_string())
            .unwrap_or_else(|| harness.to_string()),
        (ProcessingKind::Source, None) => "Source sync".into(),
    }
}
