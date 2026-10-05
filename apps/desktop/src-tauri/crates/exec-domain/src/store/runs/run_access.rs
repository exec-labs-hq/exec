use rusqlite::{params, OptionalExtension};

use super::super::{db_error, Store};

impl Store {
    pub fn loop_run_max_seconds(
        &self,
        user_id: &str,
        loop_id: &str,
    ) -> Result<Option<i64>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT COALESCE(
                   lp.time_limit_seconds,
                   (SELECT run.max_run_seconds FROM runs AS run
                    WHERE run.loop_id=lp.id ORDER BY run.attempt_no DESC,run.id DESC LIMIT 1)
                 ) FROM loops AS lp
                 WHERE lp.id=?1 AND lp.user_id=?2 AND lp.archived_at_ms IS NULL",
                params![loop_id, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)
            .map(|value| value.flatten())
    }
}
