//! Read model for the Processing screen.

use chrono::Utc;
use exec_memory_protocol::errors::MemoryProtocolError;
use exec_memory_protocol::{LessonsToday, ProcessingStatus, WriterSummary};
use rusqlite::Connection;

mod background;

use super::queries_judgment::local_day;
use super::queries_settings::get_settings;
use crate::processing;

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
    let now = Utc::now().timestamp();
    let work = processing::needing_work(conn, project_id, MAX_ITEMS, now)?;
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
        chats: work.chats,
        more_chats: work.more,
        recent: processing::recently_done(conn, project_id, MAX_RECENT, now)?,
        background: background::current_items(conn)?,
        writer,
        lessons_today: Some(LessonsToday {
            used: used.max(0) as u32,
            limit: settings.lessons_per_day,
        }),
    })
}

fn internal(error: impl ToString) -> MemoryProtocolError {
    MemoryProtocolError::Internal(error.to_string())
}
