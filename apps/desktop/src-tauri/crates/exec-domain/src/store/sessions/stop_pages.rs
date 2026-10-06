//! Cursor by durable timestamp and key, so failed stops cannot monopolize a pass.
use super::accept::{read, COLUMNS};
use super::StartRequest;
use crate::store::{db_error, Store};
use rusqlite::params;
impl Store {
    pub fn starts_needing_close_page(
        &self,
        after: Option<&(i64, String)>,
        limit: i64,
    ) -> Result<Vec<StartRequest>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {COLUMNS} FROM agent_start_requests
    WHERE stop_requested_at_ms IS NOT NULL AND closed_at_ms IS NULL
      AND (?2 IS NULL OR (stop_requested_at_ms,idempotency_key)>(?2,?3))
    ORDER BY stop_requested_at_ms,idempotency_key LIMIT ?1"
            ))
            .map_err(db_error)?;
        let rows = statement
            .query_map(
                params![
                    limit.clamp(1, 5),
                    after.map(|row| row.0),
                    after.map(|row| row.1.as_str())
                ],
                read,
            )
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }
}
