use super::*;

impl Store {
    /// Create a Loop, and for a Goal Loop admit its first Run, in one
    /// transaction.
    ///
    /// A Goal Loop that was created but whose first Run was not admitted would be
    /// a Loop that looks like it is working and never does anything, which is the
    /// worst of the available failure modes.
    pub fn create_loop(
        &self,
        user_id: &str,
        input: &NewLoop,
        now_ms: i64,
    ) -> Result<LoopRecord, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        require_live_project(&transaction, user_id, &input.project_id)?;
        let (local_time, weekdays, timezone) = match &input.schedule {
            Some(schedule) => (
                Some(schedule.local_time.as_str()),
                Some(schedule.weekdays),
                Some(schedule.timezone.as_str()),
            ),
            None => (None, None, None),
        };
        transaction
            .execute(
                "INSERT INTO loops(id, user_id, organization_id, repository_id, name, objective, \
                   loop_type, state, schedule_local_time, schedule_weekdays, schedule_timezone, \
                   max_run_seconds, version, next_due_at_ms, schedule_cursor_ms, \
                   created_at_ms, updated_at_ms) \
                 VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, 'enabled', ?8, ?9, ?10, ?11, 1, ?12, NULL, ?13, ?13)",
                params![
                    input.id,
                    user_id,
                    input.organization_id,
                    input.project_id,
                    input.name,
                    input.objective,
                    match input.loop_type {
                        LoopType::Goal => "goal",
                        LoopType::Scheduled => "scheduled",
                    },
                    local_time,
                    weekdays,
                    timezone,
                    input.max_run_seconds,
                    input.next_due_at_ms,
                    now_ms,
                ],
            )
            .map_err(db_error)?;
        let record = read_loop(&transaction, user_id, &input.id)?
            .ok_or_else(|| "Loop could not be created".to_string())?;
        enqueue_loop_projection(&transaction, user_id, &record, false, now_ms)?;
        if record.loop_type == LoopType::Goal {
            let outcome = admit(
                &transaction,
                user_id,
                &record,
                TriggerKind::GoalInitial,
                None,
                &format!("goal:{user_id}:{}", record.id),
                now_ms,
            )?;
            // Every admission decision is recorded, including this one. A Goal
            // Loop whose first Run was refused for capacity would otherwise show
            // a person nothing at all where the explanation should be.
            record_decision(&transaction, &record.id, None, &outcome, now_ms)?;
        }
        transaction.commit().map_err(db_error)?;
        Ok(record)
    }

    /// Apply an edit, refusing a stale expected version.
    ///
    /// Editing never rewrites a Run that already exists: Runs carry their own
    /// snapshot of what they were asked to do.
    pub fn update_loop(
        &self,
        user_id: &str,
        loop_id: &str,
        expected_version: i64,
        patch: &LoopPatch,
        now_ms: i64,
    ) -> Result<LoopRecord, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let current = read_loop(&transaction, user_id, loop_id)?
            .ok_or_else(|| "That Loop is no longer available.".to_string())?;
        if current.version != expected_version {
            return Err("This Loop changed since you loaded it. Reload and try again.".to_string());
        }
        if patch
            .loop_type
            .is_some_and(|requested| requested != current.loop_type)
        {
            return Err(
                "A Loop keeps the trigger it was created with. Create a new Loop to change it."
                    .to_string(),
            );
        }
        let schedule = patch.schedule.clone().or(current.schedule.clone());
        let (local_time, weekdays, timezone) = match (&current.loop_type, &schedule) {
            (LoopType::Scheduled, Some(schedule)) => (
                Some(schedule.local_time.clone()),
                Some(schedule.weekdays),
                Some(schedule.timezone.clone()),
            ),
            _ => (None, None, None),
        };
        transaction
            .execute(
                "UPDATE loops SET name = ?3, objective = ?4, state = ?5, \
                   schedule_local_time = ?6, schedule_weekdays = ?7, schedule_timezone = ?8, \
                   max_run_seconds = ?9, next_due_at_ms = ?10, version = version + 1, \
                   updated_at_ms = ?11 \
                 WHERE id = ?1 AND user_id = ?2 AND deleted_at_ms IS NULL",
                params![
                    loop_id,
                    user_id,
                    patch.name.as_ref().unwrap_or(&current.name),
                    patch.objective.as_ref().unwrap_or(&current.objective),
                    match patch.state.unwrap_or(current.state) {
                        LoopState::Enabled => "enabled",
                        LoopState::Paused => "paused",
                    },
                    local_time,
                    weekdays,
                    timezone,
                    patch.max_run_seconds.unwrap_or(current.max_run_seconds),
                    patch.next_due_at_ms.unwrap_or(current.next_due_at_ms),
                    now_ms,
                ],
            )
            .map_err(db_error)?;
        let updated = read_loop(&transaction, user_id, loop_id)?
            .ok_or_else(|| "That Loop is no longer available.".to_string())?;
        enqueue_loop_projection(&transaction, user_id, &updated, false, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(updated)
    }

    /// Tombstone a Loop and settle the work it owns.
    ///
    /// A queued Run is stopped, because nobody asked for work from a Loop they
    /// just deleted. A Run that is already preparing or ready is left alone: it
    /// owns a workspace on disk, and silently discarding somebody's prepared work
    /// is not a deletion they asked for.
    pub fn delete_loop(
        &self,
        user_id: &str,
        loop_id: &str,
        expected_version: i64,
        now_ms: i64,
    ) -> Result<(), String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let current = read_loop(&transaction, user_id, loop_id)?
            .ok_or_else(|| "That Loop is no longer available.".to_string())?;
        if current.version != expected_version {
            return Err("This Loop changed since you loaded it. Reload and try again.".to_string());
        }
        let queued: Vec<String> = collect_ids(
            &transaction,
            "SELECT id FROM loop_runs WHERE loop_id = ?1 AND status = 'queued'",
            params![loop_id],
        )?;
        for run_id in &queued {
            transaction
                .execute(
                    "UPDATE loop_run_jobs SET state = 'cancelled', claimed_by = NULL, \
                       lease_until_ms = NULL, updated_at_ms = ?2 \
                     WHERE run_id = ?1 AND state = 'queued'",
                    params![run_id, now_ms],
                )
                .map_err(db_error)?;
            settle_run(
                &transaction,
                user_id,
                run_id,
                RunStatus::Stopped,
                Some("loop_deleted"),
                now_ms,
            )?;
        }
        transaction
            .execute(
                "UPDATE loops SET deleted_at_ms = ?3, state = 'paused', next_due_at_ms = NULL, \
                   version = version + 1, updated_at_ms = ?3 \
                 WHERE id = ?1 AND user_id = ?2",
                params![loop_id, user_id, now_ms],
            )
            .map_err(db_error)?;
        let deleted = read_loop_including_deleted(&transaction, user_id, loop_id)?
            .ok_or_else(|| "That Loop is no longer available.".to_string())?;
        enqueue_loop_projection(&transaction, user_id, &deleted, true, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(())
    }
}
