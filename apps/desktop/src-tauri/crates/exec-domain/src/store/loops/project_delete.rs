//! Project deletion ends admission and records stops in the deleting transaction.
use crate::store::db_error;
use rusqlite::{params, Transaction};

pub(super) fn cancel_project_work(
    transaction: &Transaction<'_>,
    user: &str,
    repository: &str,
    now: i64,
) -> Result<(), String> {
    // A fixed number of set-based statements; no per-Run or per-agent queue.
    // Request ownership and repository were frozen by authenticated admission.
    transaction
        .execute(
            "UPDATE agent_start_requests SET
         stop_requested_at_ms=COALESCE(stop_requested_at_ms,?3),
         lease_epoch=CASE WHEN stop_requested_at_ms IS NULL THEN lease_epoch+1 ELSE lease_epoch END,
         closed_at_ms=CASE WHEN state='accepted' AND stop_requested_at_ms IS NULL
           THEN COALESCE(closed_at_ms,?3) ELSE closed_at_ms END,
         reason_code=CASE WHEN state IN ('prompted','failed') THEN reason_code ELSE 'cancelled' END,
         state=CASE WHEN state IN ('prompted','failed') THEN state ELSE 'failed' END,
         updated_at_ms=?3
         WHERE user_id=?1 AND repository_id=?2 AND closed_at_ms IS NULL",
            params![user, repository, now],
        )
        .map_err(db_error)?;
    let owned_runs = "SELECT run.id FROM runs run JOIN loops lp ON lp.id=run.loop_id
                      AND lp.user_id=run.user_id WHERE run.user_id=?1 AND lp.repository_id=?2";
    // Live orchestration children have their own generation-fenced stop lane.
    // One worker-scoped operation per uncovered active attempt also covers roots.
    transaction.execute(&format!(
        "INSERT INTO orchestration_stop_operations(operation_id,run_id,target_worker_id,
         target_generation,scope,cause,state,target_count,created_at_ms)
         SELECT 'project-stop:'||lower(hex(randomblob(16))),worker.run_id,worker.id,
           attempt.generation,'worker','user_stopped','pending',1,?3
         FROM orchestration_workers worker JOIN orchestration_worker_attempts attempt
           ON attempt.worker_id=worker.id
         WHERE worker.run_id IN ({owned_runs}) AND attempt.state IN ('admitting','running')
           AND NOT EXISTS(SELECT 1 FROM orchestration_stop_operation_targets target
             JOIN orchestration_stop_operations operation ON operation.operation_id=target.operation_id
             WHERE target.worker_id=worker.id AND target.generation=attempt.generation
               AND operation.state='pending')"), params![user,repository,now]).map_err(db_error)?;
    transaction.execute(&format!(
        "INSERT INTO orchestration_stop_operation_targets(operation_id,worker_id,generation,may_have_mutated)
         SELECT operation.operation_id,operation.target_worker_id,operation.target_generation,
           CASE WHEN attempt.state='running' THEN 1 ELSE 0 END
         FROM orchestration_stop_operations operation JOIN orchestration_worker_attempts attempt
           ON attempt.worker_id=operation.target_worker_id AND attempt.generation=operation.target_generation
         WHERE operation.run_id IN ({owned_runs}) AND operation.state='pending'
           AND NOT EXISTS(SELECT 1 FROM orchestration_stop_operation_targets target
             WHERE target.operation_id=operation.operation_id)"),params![user,repository]).map_err(db_error)?;
    transaction
        .execute(
            &format!(
                "DELETE FROM orchestration_queued_requests WHERE parent_run_id IN ({owned_runs})"
            ),
            params![user, repository],
        )
        .map_err(db_error)?;
    transaction.execute(&format!(
        "UPDATE run_jobs SET state='cancelled',claimed_by=NULL,lease_until_ms=NULL,
         fence=fence+1,updated_at_ms=?3 WHERE run_id IN ({owned_runs}) AND state IN ('queued','claimed')"),
        params![user,repository,now]).map_err(db_error)?;
    transaction
        .execute(
            &format!(
        "UPDATE runs SET phase='settled',outcome='stopped',ended_at_ms=COALESCE(ended_at_ms,?3),
         children_closed_at_ms=COALESCE(children_closed_at_ms,?3),updated_at_ms=?3,version=version+1
         WHERE id IN ({owned_runs}) AND phase<>'settled'"),
            params![user, repository, now],
        )
        .map_err(db_error)?;
    Ok(())
}
