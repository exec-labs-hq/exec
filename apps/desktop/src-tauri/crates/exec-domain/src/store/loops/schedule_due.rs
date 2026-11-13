//! Which scheduled Loops are due, and what to do with rows that cannot be read.

use rusqlite::params;

use super::schedule::{schedule_from_row, SCHEDULE_COLUMNS};
use super::LoopSchedule;
use crate::store::{db_error, Store};

const DUE_LOOP_LIMIT: i64 = 100;

/// One bounded read of the due Loops.
#[derive(Debug, Default)]
pub struct DueLoops {
    /// Readable schedules in due order, at most the requested limit.
    pub schedules: Vec<LoopSchedule>,
    /// Ids of rows that matched but could not be decoded, within the scan bound.
    pub unreadable: Vec<String>,
}

impl Store {
    /// Lists due enabled Loop schedules in stable due-time order.
    pub fn due_loops(
        &self,
        user_id: &str,
        now_ms: i64,
        limit: i64,
    ) -> Result<Vec<LoopSchedule>, String> {
        Ok(self.scan_due_loops(user_id, now_ms, limit)?.schedules)
    }

    /// Like [`Self::due_loops`], and also reports the rows it had to skip.
    ///
    /// Read-only. The scan is bounded to a few times `limit` so damaged rows
    /// can never turn one pass into an unbounded read under the connection lock.
    pub fn scan_due_loops(
        &self,
        user_id: &str,
        now_ms: i64,
        limit: i64,
    ) -> Result<DueLoops, String> {
        let limit = limit.clamp(1, DUE_LOOP_LIMIT) as usize;
        let max_scanned = limit.saturating_mul(4).max(64);
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {SCHEDULE_COLUMNS}
                 FROM loops AS lp
                 JOIN repositories AS repository
                   ON repository.id=lp.repository_id
                  AND repository.user_id=lp.user_id
                  AND repository.deleted_at IS NULL
                 WHERE lp.user_id=?1 AND lp.archived_at_ms IS NULL
                   AND lp.schedule_state='enabled' AND lp.schedule_json IS NOT NULL
                   AND (lp.next_due_at_ms IS NULL OR lp.next_due_at_ms<=?2)
                 ORDER BY (lp.next_due_at_ms IS NULL) DESC,lp.next_due_at_ms ASC,lp.id ASC
                 LIMIT ?3"
            ))
            .map_err(db_error)?;
        let mut rows = statement
            .query(params![user_id, now_ms, max_scanned as i64])
            .map_err(db_error)?;
        let mut found = DueLoops::default();
        while found.schedules.len() < limit {
            let Some(row) = rows.next().map_err(db_error)? else {
                break;
            };
            match schedule_from_row(row) {
                Ok(schedule) => found.schedules.push(schedule),
                // The id column is plain text, so it stays readable when a later column is not.
                Err(_) => found.unreadable.extend(row.get::<_, String>(0).ok()),
            }
        }
        Ok(found)
    }

    /// Moves unreadable Loops' next due time to `until_ms`.
    ///
    /// The row is left exactly as found (schedule, state, version), so it can
    /// be inspected or repaired, and a later build that can read it picks it
    /// up again. It just stops being re-read and re-logged on every pass.
    pub fn defer_unreadable_loops(
        &self,
        user_id: &str,
        loop_ids: &[String],
        until_ms: i64,
    ) -> Result<(), String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection.transaction().map_err(db_error)?;
        for loop_id in loop_ids {
            transaction
                .execute(
                    "UPDATE loops SET next_due_at_ms=?3
                     WHERE id=?1 AND user_id=?2 AND archived_at_ms IS NULL",
                    params![loop_id, user_id, until_ms],
                )
                .map_err(db_error)?;
        }
        transaction.commit().map_err(db_error)
    }
}
