//! The resumable backfill that maps events stored before the triggers existed.
//!
//! The cursor is the event's text primary key, never its rowid. A table with a text primary key
//! has an implicit rowid that `VACUUM`, and therefore a restored backup, may renumber, and a rowid
//! cursor would then skip events without any way to notice. The key survives both, so reaching the
//! end of the scan is proof that every event with text was visited. Events written after the
//! triggers went in are mapped by the triggers, and the scan skips them.

use rusqlite::{params, Connection, TransactionBehavior};

use super::{internal, phase, set_phase, Phase};
use exec_memory_protocol::errors::MemoryProtocolError;

/// Most events one backfill batch maps, so a batch is a short write.
pub const BATCH_EVENTS: usize = 400;
/// Most message text one batch reads, so a few huge events cannot make a long write.
pub const BATCH_BYTES: usize = 8 * 1024 * 1024;

/// What one backfill batch did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Progress {
    /// Not building, so there is nothing to do.
    Idle,
    /// More events remain; run another batch.
    More { mapped: usize },
    /// Everything with text is indexed and the new index now serves.
    Ready,
}

/// Maps the next bounded slice of events that were stored before the triggers existed. Resumable
/// from the stored cursor, idempotent, and one short transaction.
pub fn backfill_batch(conn: &mut Connection) -> Result<Progress, MemoryProtocolError> {
    if phase(conn)? != Phase::Building {
        return Ok(Progress::Idle);
    }
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(internal)?;
    let cursor: String = tx
        .query_row(
            "SELECT cursor_id FROM trajectory_search_state WHERE id = 1",
            [],
            |row| row.get(0),
        )
        .map_err(internal)?;
    let mut mapped = 0usize;
    let mut last = cursor.clone();
    let mut bytes = 0usize;
    let mut visited = 0usize;
    let mut stopped_early = false;
    {
        let mut scan = tx
            .prepare(
                "SELECT e.id, length(e.content_redacted) FROM trajectory_events e
                 WHERE e.id > ?1 AND e.content_redacted IS NOT NULL ORDER BY e.id LIMIT ?2",
            )
            .map_err(internal)?;
        let mut rows = scan
            .query(params![cursor, BATCH_EVENTS as i64])
            .map_err(internal)?;
        let mut insert_map = tx
            .prepare("INSERT OR IGNORE INTO trajectory_search_map(event_id) VALUES (?1)")
            .map_err(internal)?;
        let mut index = tx
            .prepare(
                "INSERT INTO trajectory_search(rowid, title, content_text)
                 SELECT seq, title, content_text FROM trajectory_search_source WHERE seq = ?1",
            )
            .map_err(internal)?;
        while let Some(row) = rows.next().map_err(internal)? {
            let id: String = row.get(0).map_err(internal)?;
            let size: i64 = row.get(1).map_err(internal)?;
            visited += 1;
            // A trigger may already have mapped this event after the switch was turned on.
            if insert_map.execute([&id]).map_err(internal)? == 1 {
                index.execute([tx.last_insert_rowid()]).map_err(internal)?;
                mapped += 1;
            }
            last = id;
            bytes += size.max(0) as usize;
            if bytes >= BATCH_BYTES {
                stopped_early = true;
                break;
            }
        }
    }
    let exhausted = !stopped_early && visited < BATCH_EVENTS;
    if exhausted {
        set_phase(&tx, Phase::Ready, &last)?;
    } else {
        set_phase(&tx, Phase::Building, &last)?;
    }
    tx.commit().map_err(internal)?;
    Ok(if exhausted {
        Progress::Ready
    } else {
        Progress::More { mapped }
    })
}
