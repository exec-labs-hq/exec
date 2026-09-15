use super::*;

impl Store {
    /// Every Loop this person owns in one organization, newest change first.
    ///
    /// Scoped by organization because that is what the person chose in the
    /// interface. A Loop belongs to exactly one organization, and showing the
    /// Loops of a workspace somebody is not currently in - or worse, letting
    /// them act on one - is a boundary violation whether or not the rows all
    /// belong to the same account.
    pub fn list_loops(
        &self,
        user_id: &str,
        organization_id: &str,
    ) -> Result<Vec<LoopRecord>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {LOOP_COLUMNS} FROM loops \
                 WHERE user_id = ?1 AND organization_id = ?2 AND deleted_at_ms IS NULL \
                 ORDER BY updated_at_ms DESC, id DESC LIMIT ?3"
            ))
            .map_err(db_error)?;
        let rows = statement
            .query_map(
                params![user_id, organization_id, LOOP_PAGE_LIMIT],
                loop_from_row,
            )
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    /// The scheduled Loops that are due now, oldest due first.
    ///
    /// Background scheduling deliberately crosses every organization this
    /// person belongs to: a Loop does not stop keeping time because its owner
    /// is looking at a different workspace.
    ///
    /// Due-ness is asked of the database rather than filtered in Rust. Reading
    /// a page of all Loops ordered by recent change and filtering it here is
    /// how an older Loop starves: admitting a Run updates the Loop, so the
    /// busiest Loops keep re-entering the first page and the quiet Loop below
    /// it is never examined. Ordering by when something is due, and taking only
    /// what is due, makes the oldest unserved occurrence the first one served.
    pub fn due_scheduled_loops(
        &self,
        user_id: &str,
        now_ms: i64,
        limit: i64,
    ) -> Result<Vec<LoopRecord>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {LOOP_COLUMNS} FROM loops \
                 WHERE user_id = ?1 AND deleted_at_ms IS NULL \
                   AND loop_type = 'scheduled' AND state = 'enabled' \
                   AND (next_due_at_ms IS NULL OR next_due_at_ms <= ?2) \
                 ORDER BY (next_due_at_ms IS NULL) DESC, next_due_at_ms ASC, id ASC \
                 LIMIT ?3"
            ))
            .map_err(db_error)?;
        let rows = statement
            .query_map(params![user_id, now_ms, limit.clamp(1, 500)], loop_from_row)
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }

    pub fn get_loop(&self, user_id: &str, loop_id: &str) -> Result<Option<LoopRecord>, String> {
        let connection = self.lock_connection()?;
        read_loop(&connection, user_id, loop_id)
    }

    /// One page of one Loop's Runs, newest first.
    ///
    /// Paging is keyset rather than offset: `after` is the last row the caller
    /// already has, and the next page continues strictly below it. An offset
    /// over a list that grows at the top skips or repeats rows exactly when a
    /// Run is admitted while somebody is reading history.
    pub fn list_loop_runs(
        &self,
        user_id: &str,
        loop_id: &str,
        limit: i64,
        after: Option<RunCursor>,
    ) -> Result<Vec<RunRecord>, String> {
        let connection = self.lock_connection()?;
        let (created_at_ms, id) = match &after {
            Some(cursor) => (Some(cursor.created_at_ms), Some(cursor.id.as_str())),
            None => (None, None),
        };
        let mut statement = connection
            .prepare(&format!(
                "SELECT {RUN_COLUMNS} FROM loop_runs WHERE user_id = ?1 AND loop_id = ?2 \
                   AND (?4 IS NULL OR (created_at_ms, id) < (?4, ?5)) \
                 ORDER BY created_at_ms DESC, id DESC LIMIT ?3"
            ))
            .map_err(db_error)?;
        let rows = statement
            .query_map(
                params![
                    user_id,
                    loop_id,
                    limit.clamp(1, RUN_PAGE_LIMIT),
                    created_at_ms,
                    id
                ],
                run_from_row,
            )
            .map_err(db_error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_error)
    }
}
