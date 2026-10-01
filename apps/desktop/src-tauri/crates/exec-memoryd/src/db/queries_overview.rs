//! Memory overview aggregate queries for memory.db.

use rusqlite::Connection;

use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::types::{MemoryOverview, ServiceHealth};

pub fn get_memory_overview(
    conn: &Connection,
    health: ServiceHealth,
) -> Result<MemoryOverview, MemoryProtocolError> {
    let total_active_memories: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memories WHERE status = 'active'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);

    let pending_candidates_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM memory_candidates WHERE status = 'pending'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);

    let total_trajectories: i64 = conn
        .query_row("SELECT COUNT(*) FROM trajectories", [], |r| r.get(0))
        .unwrap_or(0);

    let total_stored_bytes: i64 = conn
        .query_row(
            "SELECT COALESCE(SUM(stored_bytes), 0) FROM source_status",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);

    let sync_state = crate::queue::store::get_aggregate_sync_status(conn).ok();
    let queued_count = sync_state
        .as_ref()
        .map(|s| s.queued_sources_count)
        .unwrap_or(0);
    let last_sync = sync_state.as_ref().and_then(|s| s.last_completed_sync_at);
    let processing_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sync_queue WHERE status IN ('queued', 'retry_wait', 'leased', 'running', 'blocked')",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let attention_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sync_queue WHERE status IN ('blocked', 'failed')",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);

    Ok(MemoryOverview {
        health,
        pending_candidate_count: pending_candidates_count as usize,
        total_stored_bytes: total_stored_bytes as u64,
        active_memory_count: total_active_memories as usize,
        total_trajectory_count: total_trajectories as usize,
        sync_state,
        queued_source_count: queued_count,
        last_successful_sync_at: last_sync,
        processing_count: processing_count.max(0) as usize,
        attention_count: attention_count.max(0) as usize,
    })
}
