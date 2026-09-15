use crate::store::Store;

impl Store {
    /// Which coding agents each of a user's worktrees has used, most-recent
    /// first. This answers the sidebar's "show the agents this worktree used"
    /// without loading any conversation content: one grouped read over the
    /// existing `conversations_harness_idx`.
    pub fn thread_harness_usage(
        &self,
        user_id: &str,
    ) -> Result<Vec<(String, Vec<String>)>, String> {
        let guard = self.lock_connection()?;
        let mut statement = guard
            .prepare(
                "SELECT thread_id, harness_id, MAX(updated_at) AS recent \
                 FROM conversations \
                 WHERE user_id = ?1 AND deleted_at IS NULL AND archived_at IS NULL \
                 GROUP BY thread_id, harness_id \
                 ORDER BY thread_id, recent DESC",
            )
            .map_err(crate::store::db_error)?;
        let rows = statement
            .query_map([user_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(crate::store::db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(crate::store::db_error)?;
        drop(statement);
        let mut grouped: Vec<(String, Vec<String>)> = Vec::new();
        for (thread_id, harness_id) in rows {
            match grouped.last_mut() {
                Some((existing, harnesses)) if *existing == thread_id => harnesses.push(harness_id),
                _ => grouped.push((thread_id, vec![harness_id])),
            }
        }
        Ok(grouped)
    }
}
