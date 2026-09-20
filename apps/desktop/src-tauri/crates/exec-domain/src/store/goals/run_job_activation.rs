use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};

use super::super::{db_error, Store};
use super::runs::row_to_run;
use super::{enqueue_run_projection_in_transaction, RunRecord};

fn claimed_job_is_owned(
    transaction: &Transaction<'_>,
    run_id: &str,
    worker_id: &str,
    fence: i64,
) -> Result<bool, String> {
    transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM run_jobs
             WHERE run_id=?1 AND state='claimed' AND claimed_by=?2 AND fence=?3)",
            params![run_id, worker_id, fence],
            |row| row.get(0),
        )
        .map_err(db_error)
}

fn read_run(
    transaction: &Transaction<'_>,
    user_id: &str,
    run_id: &str,
) -> Result<Option<RunRecord>, String> {
    transaction
        .query_row(
            "SELECT id,goal_id,user_id,organization_id,repository_id,attempt_no,
                    trigger,thread_id,parent_conversation_id,phase,outcome,
                    brief_snapshot,max_run_seconds,report_timestamp_ms,
                    created_at_ms,updated_at_ms,version,
                    scheduled_for_ms,deadline_at_ms,started_at_ms,ended_at_ms,goal_version,reseat_count
             FROM runs WHERE id=?1 AND user_id=?2",
            params![run_id, user_id],
            |row| row_to_run(row, 0).map(|run| run.expect("selected Run exists")),
        )
        .optional()
        .map_err(db_error)
}

impl Store {
    /// Return the bounded set of local owners with setup work to recover or run.
    ///
    /// This intentionally reads durable ownership rather than an authenticated
    /// session. A queued local Run remains safe to start while offline or after
    /// the UI signs out because its repository, thread, and user are already
    /// fixed at admission.
    pub fn run_job_users_needing_service(&self, limit: i64) -> Result<Vec<String>, String> {
        let limit = limit.clamp(1, 32);
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT run.user_id
                 FROM run_jobs AS job JOIN runs AS run ON run.id=job.run_id
                 WHERE job.state IN ('queued','claimed') AND run.phase IN ('planning','preparing')
                 GROUP BY run.user_id
                 ORDER BY MIN(run.created_at_ms),run.user_id LIMIT ?1",
            )
            .map_err(db_error)?;
        let users = statement
            .query_map([limit], |row| row.get(0))
            .map_err(db_error)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(db_error)?;
        Ok(users)
    }

    /// Bind a newly seated parent while the claimed Run remains preparing.
    ///
    /// The job fence remains the sole authority until this transaction commits.
    /// A stale process can create a native session, but it cannot attach that
    /// session to a later claimant's Run.
    #[allow(clippy::too_many_arguments)]
    pub fn bind_claimed_run_job_parent(
        &self,
        user_id: &str,
        run_id: &str,
        worker_id: &str,
        fence: i64,
        parent_conversation_id: &str,
        now_ms: i64,
    ) -> Result<Option<RunRecord>, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        if !claimed_job_is_owned(&transaction, run_id, worker_id, fence)? {
            transaction.commit().map_err(db_error)?;
            return Ok(None);
        }
        let changed = transaction
            .execute(
                "UPDATE runs
                 SET parent_conversation_id=?3,
                     version=version+1,updated_at_ms=?4
                 WHERE id=?1 AND user_id=?2 AND thread_id=(
                   SELECT thread_id FROM conversations
                   WHERE id=?3 AND user_id=?2 AND deleted_at IS NULL
                 ) AND phase='preparing' AND parent_conversation_id IS NULL",
                params![run_id, user_id, parent_conversation_id, now_ms,],
            )
            .map_err(db_error)?;
        if changed != 1 {
            transaction.commit().map_err(db_error)?;
            return Ok(None);
        }
        let run = read_run(&transaction, user_id, run_id)?
            .ok_or_else(|| "Run is unavailable.".to_string())?;
        enqueue_run_projection_in_transaction(&transaction, &run, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(Some(run))
    }

    /// Start a parent-bound Run only after its opening objective was accepted.
    ///
    /// Binding first lets the opening parent delegate against the durable Run,
    /// but the job remains claimed until its first message has been accepted.
    /// The same fence therefore guards both irreversible edges.
    #[allow(clippy::too_many_arguments)]
    pub fn start_bound_run_job(
        &self,
        user_id: &str,
        run_id: &str,
        worker_id: &str,
        fence: i64,
        parent_conversation_id: &str,
        now_ms: i64,
    ) -> Result<Option<RunRecord>, String> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        if !claimed_job_is_owned(&transaction, run_id, worker_id, fence)? {
            transaction.commit().map_err(db_error)?;
            return Ok(None);
        }
        let changed = transaction
            .execute(
                "UPDATE runs
                 SET phase='running',started_at_ms=?4,
                     deadline_at_ms=?4 + (max_run_seconds * 1000),
                     version=version+1,updated_at_ms=?4
                 WHERE id=?1 AND user_id=?2 AND parent_conversation_id=?3
                   AND phase='preparing'",
                params![run_id, user_id, parent_conversation_id, now_ms],
            )
            .map_err(db_error)?;
        if changed == 0 {
            transaction.commit().map_err(db_error)?;
            return Ok(None);
        }
        transaction
            .execute(
                "UPDATE run_jobs
                 SET state='succeeded',claimed_by=NULL,lease_until_ms=NULL,
                     updated_at_ms=?4
                 WHERE run_id=?1 AND state='claimed' AND claimed_by=?2 AND fence=?3",
                params![run_id, worker_id, fence, now_ms],
            )
            .map_err(db_error)?;
        let run = read_run(&transaction, user_id, run_id)?
            .ok_or_else(|| "Run is unavailable.".to_string())?;
        enqueue_run_projection_in_transaction(&transaction, &run, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(Some(run))
    }
}
