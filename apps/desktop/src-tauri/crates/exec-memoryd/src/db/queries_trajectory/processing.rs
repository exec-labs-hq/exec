//! Memory processing state for the chats on one page of results.

use std::collections::HashMap;

use chrono::Utc;
use exec_memory_protocol::{errors::MemoryProtocolError, types::TrajectoryRecord};
use rusqlite::Connection;

pub(super) fn attach_processing(
    conn: &Connection,
    records: &mut [TrajectoryRecord],
) -> Result<(), MemoryProtocolError> {
    let ids: Vec<String> = records.iter().map(|record| record.id.clone()).collect();
    let mut by_id: HashMap<String, _> =
        crate::processing::for_ids(conn, &ids, Utc::now().timestamp())?
            .into_iter()
            .map(|chat| (chat.trajectory_id.clone(), chat))
            .collect();
    for record in records {
        record.processing = by_id.remove(&record.id);
    }
    Ok(())
}
