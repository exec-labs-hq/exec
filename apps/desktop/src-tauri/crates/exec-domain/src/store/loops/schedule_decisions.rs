use rusqlite::{params, OptionalExtension, Transaction};

use super::super::db_error;
use super::LoopScheduleSkipReason;

pub(super) const MAX_RECORDED_MISSES: usize = 10;
const DECISIONS_KEPT_PER_LOOP: i64 = 50;

pub(super) fn live_run_skip_reason(
    transaction: &Transaction<'_>,
    loop_id: &str,
) -> Result<Option<LoopScheduleSkipReason>, String> {
    transaction
        .query_row(
            "SELECT job.state FROM runs AS run
             LEFT JOIN run_jobs AS job ON job.run_id=run.id
             WHERE run.loop_id=?1 AND run.phase<>'settled'
             ORDER BY run.created_at_ms,run.id LIMIT 1",
            [loop_id],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()
        .map(|state| {
            state.map(|job_state| match job_state.as_deref() {
                Some("queued") => LoopScheduleSkipReason::RunAlreadyQueued,
                Some(_) | None => LoopScheduleSkipReason::RunStillActive,
            })
        })
        .map_err(db_error)
}

pub(super) fn record_schedule_decision(
    transaction: &Transaction<'_>,
    loop_id: &str,
    occurrence_ms: Option<i64>,
    decision: &str,
    reason_code: &str,
    run_id: Option<&str>,
    now_ms: i64,
) -> Result<(), String> {
    transaction
        .execute(
            "INSERT INTO loop_schedule_decisions(
               loop_id,occurrence_ms,decided_at_ms,decision,reason_code,run_id
             ) VALUES(?1,?2,?3,?4,?5,?6)",
            params![
                loop_id,
                occurrence_ms,
                now_ms,
                decision,
                reason_code,
                run_id
            ],
        )
        .map_err(db_error)?;
    transaction
        .execute(
            "DELETE FROM loop_schedule_decisions
             WHERE loop_id=?1 AND id NOT IN (
               SELECT id FROM loop_schedule_decisions WHERE loop_id=?1
               ORDER BY decided_at_ms DESC,id DESC LIMIT ?2
             )",
            params![loop_id, DECISIONS_KEPT_PER_LOOP],
        )
        .map_err(db_error)?;
    Ok(())
}
