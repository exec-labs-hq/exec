use super::*;

/// The one place a Run is admitted.
///
/// Every trigger goes through here, so the capacity rules, the one-active and
/// one-queued limits, and the idempotency of a repeated trigger are stated once.
/// The unique indexes behind these checks are the real guarantee; these
/// predicates exist to produce a reason a person can read instead of a
/// constraint violation.
pub fn admit(
    connection: &Connection,
    user_id: &str,
    record: &LoopRecord,
    trigger: TriggerKind,
    scheduled_for_ms: Option<i64>,
    activation_key: &str,
    now_ms: i64,
) -> Result<Admission, String> {
    if let Some(existing) = connection
        .query_row(
            "SELECT id FROM loop_runs WHERE activation_key = ?1",
            params![activation_key],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(db_error)?
    {
        return Ok(Admission::Existing(existing));
    }
    if record.state == LoopState::Paused {
        return Ok(Admission::Skipped(SkipReason::LoopPaused));
    }
    if !project_is_live(connection, user_id, &record.project_id)? {
        return Ok(Admission::Skipped(SkipReason::ProjectUnavailable));
    }
    let active: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM loop_runs WHERE loop_id = ?1 \
             AND status IN ('preparing', 'ready', 'blocked')",
            params![record.id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    if active > 0 {
        return Ok(Admission::Skipped(SkipReason::RunStillActive));
    }
    let queued: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM loop_runs WHERE loop_id = ?1 AND status = 'queued'",
            params![record.id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    if queued > 0 {
        return Ok(Admission::Skipped(SkipReason::RunAlreadyQueued));
    }
    // Admission is a queue bound, not an execution bound. A trigger that
    // arrives while the Project is busy still produces a Run; the dispatcher
    // decides when it starts. Only a genuinely unbounded backlog is refused,
    // and with one waiting Run per Loop that takes a hundred Loops on one
    // Project all due at the same moment.
    if project_waiting(connection, &record.project_id)? >= PROJECT_QUEUE_LIMIT {
        return Ok(Admission::Skipped(SkipReason::ProjectQueueFull));
    }
    if host_waiting(connection, user_id)? >= HOST_QUEUE_LIMIT {
        return Ok(Admission::Skipped(SkipReason::HostQueueFull));
    }

    let run_id = format!("run_{}", uuid::Uuid::new_v4());
    connection
        .execute(
            "INSERT INTO loop_runs(id, loop_id, user_id, organization_id, repository_id, \
               trigger_kind, scheduled_for_ms, activation_key, status, version, definition_version, \
               snapshot_name, snapshot_objective, snapshot_max_run_seconds, report_timestamp_ms, \
               created_at_ms, updated_at_ms) \
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'queued', 1, ?9, ?10, ?11, ?12, ?13, ?13, ?13)",
            params![
                run_id,
                record.id,
                user_id,
                record.organization_id,
                record.project_id,
                trigger.as_str(),
                scheduled_for_ms,
                activation_key,
                record.version,
                record.name,
                record.objective,
                record.max_run_seconds,
                now_ms,
            ],
        )
        .map_err(db_error)?;
    connection
        .execute(
            "INSERT INTO loop_run_jobs(run_id, state, attempt, fence, not_before_ms, \
               created_at_ms, updated_at_ms) VALUES(?1, 'queued', 0, 0, ?2, ?2, ?2)",
            params![run_id, now_ms],
        )
        .map_err(db_error)?;
    let run = read_run(connection, user_id, &run_id)?
        .ok_or_else(|| "Run could not be admitted".to_string())?;
    enqueue_run_projection(connection, user_id, &run, now_ms)?;
    Ok(Admission::Admitted(run_id))
}

/// Move a Run to a terminal or blocked state and release what it was holding.
pub fn settle_run(
    connection: &Connection,
    user_id: &str,
    run_id: &str,
    status: RunStatus,
    reason_code: Option<&str>,
    now_ms: i64,
) -> Result<(), String> {
    let terminal_at = if status.is_terminal() {
        Some(now_ms)
    } else {
        None
    };
    connection
        .execute(
            "UPDATE loop_runs SET status = ?2, reason_code = ?3, terminal_at_ms = ?4, \
               version = version + 1, updated_at_ms = ?5 WHERE id = ?1",
            params![run_id, status.as_str(), reason_code, terminal_at, now_ms],
        )
        .map_err(db_error)?;
    if let Some(run) = read_run(connection, user_id, run_id)? {
        enqueue_run_projection(connection, user_id, &run, now_ms)?;
    }
    Ok(())
}

pub fn owns_claim(
    connection: &Connection,
    run_id: &str,
    worker_id: &str,
    fence: i64,
) -> Result<bool, String> {
    connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM loop_run_jobs \
             WHERE run_id = ?1 AND state = 'claimed' AND claimed_by = ?2 AND fence = ?3)",
            params![run_id, worker_id, fence],
            |row| row.get(0),
        )
        .map_err(db_error)
}

/// One notification per Run state, inserted beside the state change it describes.
/// A repeat of the same state is not a second notification.
pub fn queue_notification(
    connection: &Connection,
    run: &RunRecord,
    now_ms: i64,
) -> Result<(), String> {
    let notify = matches!(
        run.status,
        RunStatus::Ready | RunStatus::Blocked | RunStatus::Failed | RunStatus::TimeLimitExceeded
    );
    if !notify {
        return Ok(());
    }
    connection
        .execute(
            "INSERT INTO loop_notification_effects(run_id, run_version, state, available_at_ms) \
             VALUES(?1, ?2, 'pending', ?3) ON CONFLICT DO NOTHING",
            params![run.id, run.version, now_ms],
        )
        .map_err(db_error)?;
    Ok(())
}

/// Record why an occurrence did or did not become a Run, and keep the history
/// bounded.
pub fn record_decision(
    connection: &Connection,
    loop_id: &str,
    occurrence_ms: Option<i64>,
    outcome: &Admission,
    now_ms: i64,
) -> Result<(), String> {
    let (decision, reason, run_id) = match outcome {
        Admission::Admitted(run_id) => ("admitted", "admitted", Some(run_id.as_str())),
        Admission::Existing(run_id) => ("admitted", "already_admitted", Some(run_id.as_str())),
        Admission::Skipped(reason) => ("skipped", reason.as_str(), None),
    };
    connection
        .execute(
            "INSERT INTO loop_admission_decisions(loop_id, occurrence_ms, decided_at_ms, \
               decision, reason_code, run_id) VALUES(?1, ?2, ?3, ?4, ?5, ?6)",
            params![loop_id, occurrence_ms, now_ms, decision, reason, run_id],
        )
        .map_err(db_error)?;
    connection
        .execute(
            "DELETE FROM loop_admission_decisions WHERE loop_id = ?1 AND id NOT IN ( \
               SELECT id FROM loop_admission_decisions WHERE loop_id = ?1 \
               ORDER BY decided_at_ms DESC, id DESC LIMIT ?2)",
            params![loop_id, DECISIONS_KEPT_PER_LOOP],
        )
        .map_err(db_error)?;
    Ok(())
}
