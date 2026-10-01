//! Aggregation queries for queue and source synchronization status.

use rusqlite::Connection;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::types::{AggregateSyncStatus, SourceSyncState, SyncJobStatus};

pub fn get_aggregate_sync_status(
    conn: &Connection,
) -> Result<AggregateSyncStatus, MemoryProtocolError> {
    let mut stmt = conn
        .prepare(
            "SELECT q.source_id, COALESCE(s.harness_id, ''), q.status, q.reason,
                    q.completed_units, q.total_units, q.diagnostic_code, q.updated_at
             FROM sync_queue q
             LEFT JOIN sources s ON q.source_id = s.id
             WHERE q.work_kind = 'reconcile_source'
               AND q.id IN (
                   SELECT id FROM sync_queue sq2
                   WHERE sq2.source_id = q.source_id
                   ORDER BY sq2.updated_at DESC LIMIT 1
               )",
        )
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    let mut sources = Vec::new();
    let mut active = 0;
    let mut queued = 0;
    let mut completed = 0;
    let mut failed = 0;

    let rows = stmt
        .query_map([], |r| {
            let sid: Option<String> = r.get(0)?;
            let hid: String = r.get(1)?;
            let st_str: String = r.get(2)?;
            let reason: String = r.get(3)?;
            let comp: Option<i64> = r.get(4)?;
            let tot: Option<i64> = r.get(5)?;
            let diag: Option<String> = r.get(6)?;
            let upd: i64 = r.get(7)?;

            let status = match st_str.as_str() {
                "leased" => SyncJobStatus::Leased,
                "running" => SyncJobStatus::Running,
                "retry_wait" => SyncJobStatus::RetryWait,
                "complete" => SyncJobStatus::Complete,
                "failed" => SyncJobStatus::Failed,
                "cancelled" => SyncJobStatus::Cancelled,
                _ => SyncJobStatus::Queued,
            };

            Ok(SourceSyncState {
                source_id: sid.unwrap_or_default(),
                harness_id: hid,
                status,
                reason,
                completed_units: comp.map(|c| c as usize),
                total_units: tot.map(|t| t as usize),
                diagnostic_code: diag,
                updated_at: upd,
            })
        })
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;

    for item in rows.flatten() {
        match item.status {
            SyncJobStatus::Running | SyncJobStatus::Leased => active += 1,
            SyncJobStatus::Queued | SyncJobStatus::RetryWait => queued += 1,
            SyncJobStatus::Complete => completed += 1,
            SyncJobStatus::Failed => failed += 1,
            _ => {}
        }
        sources.push(item);
    }

    let last_success: Option<i64> = conn
        .query_row("SELECT MAX(last_success_at) FROM source_status", [], |r| {
            r.get(0)
        })
        .unwrap_or(None);

    Ok(AggregateSyncStatus {
        is_syncing: (active + queued) > 0,
        active_sources_count: active,
        queued_sources_count: queued,
        completed_sources_count: completed,
        failed_sources_count: failed,
        last_completed_sync_at: last_success,
        sources,
    })
}
