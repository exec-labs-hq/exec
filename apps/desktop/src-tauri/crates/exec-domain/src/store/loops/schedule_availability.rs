use rusqlite::{params, OptionalExtension};

use super::super::{db_error, Store};

impl Store {
    /// Record the latest time local schedule processing was available.
    ///
    /// The returned value is the previous observation. It is durable evidence
    /// for downtime classification, not a process-local heartbeat.
    pub fn record_schedule_availability(
        &self,
        user_id: &str,
        now_ms: i64,
    ) -> Result<Option<i64>, String> {
        let connection = self.lock_connection()?;
        let previous = connection
            .query_row(
                "SELECT observed_at_ms FROM loop_schedule_availability WHERE user_id=?1",
                [user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)?;
        connection
            .execute(
                "INSERT INTO loop_schedule_availability(user_id,observed_at_ms) VALUES(?1,?2)
                 ON CONFLICT(user_id) DO UPDATE SET observed_at_ms=?2
                 WHERE observed_at_ms < ?2",
                params![user_id, now_ms],
            )
            .map_err(db_error)?;
        Ok(previous)
    }
}
