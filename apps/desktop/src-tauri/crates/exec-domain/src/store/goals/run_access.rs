use rusqlite::{params, OptionalExtension};

use super::super::{db_error, Store};

impl Store {
    pub fn goal_run_max_seconds(
        &self,
        user_id: &str,
        goal_id: &str,
    ) -> Result<Option<i64>, String> {
        self.lock_connection()?
            .query_row(
                "SELECT COALESCE(
                   goal.schedule_max_run_seconds,
                   (SELECT run.max_run_seconds FROM runs AS run
                    WHERE run.goal_id=goal.id ORDER BY run.attempt_no DESC,run.id DESC LIMIT 1)
                 ) FROM goals AS goal
                 WHERE goal.id=?1 AND goal.user_id=?2 AND goal.archived_at_ms IS NULL",
                params![goal_id, user_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_error)
            .map(|value| value.flatten())
    }
}
