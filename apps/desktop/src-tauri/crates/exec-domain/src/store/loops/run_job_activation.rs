use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};

use super::super::runs::row_to_run;
use super::super::runs::RunRecord;
use super::super::{db_error, Store};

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
            "SELECT id,loop_id,user_id,organization_id,repository_id,attempt_no,
                    trigger,thread_id,parent_conversation_id,phase,outcome,
                    brief_snapshot,max_run_seconds,report_timestamp_ms,
                    created_at_ms,updated_at_ms,version,
                    scheduled_for_ms,deadline_at_ms,started_at_ms,ended_at_ms,loop_version,reseat_count,pursuit_id,verdict,verdict_summary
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
                 WHERE job.state IN ('queued','claimed') AND run.phase IN ('queued','preparing')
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

    /// Bind a started session to its Run in one step.
    ///
    /// The session worker has already created the work tree, the conversation,
    /// and delivered the first message. The job fence is the sole authority
    /// until this commits, so a stale engine cannot attach a session to a Run a
    /// later claimant owns. A Run that settled meanwhile stays settled.
    #[allow(clippy::too_many_arguments)]
    pub fn bind_started_run_job(
        &self,
        user_id: &str,
        run_id: &str,
        worker_id: &str,
        fence: i64,
        thread_id: &str,
        conversation_id: &str,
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
                 SET thread_id=?3,parent_conversation_id=?4,phase='running',started_at_ms=?5,
                     deadline_at_ms=COALESCE(pursuit_deadline_at_ms,?5 + (max_run_seconds * 1000)),
                     version=version+1,updated_at_ms=?5
                 WHERE id=?1 AND user_id=?2 AND phase='preparing' AND parent_conversation_id IS NULL
                   AND EXISTS(SELECT 1 FROM conversations AS conversation
                              JOIN threads AS thread ON thread.id=conversation.thread_id
                              WHERE conversation.id=?4 AND conversation.thread_id=?3
                                AND conversation.user_id=?2 AND conversation.deleted_at IS NULL
                                AND thread.repository_id=runs.repository_id)",
                params![run_id, user_id, thread_id, conversation_id, now_ms],
            )
            .map_err(db_error)?;
        if changed == 0 {
            transaction.commit().map_err(db_error)?;
            return Ok(None);
        }
        transaction
            .execute(
                "UPDATE threads SET loop_id=(SELECT loop_id FROM runs WHERE id=?2) WHERE id=?1",
                params![thread_id, run_id],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE run_jobs
                 SET state='succeeded',claimed_by=NULL,lease_until_ms=NULL,updated_at_ms=?4
                 WHERE run_id=?1 AND state='claimed' AND claimed_by=?2 AND fence=?3",
                params![run_id, worker_id, fence, now_ms],
            )
            .map_err(db_error)?;
        let run = read_run(&transaction, user_id, run_id)?
            .ok_or_else(|| "Run is unavailable.".to_string())?;
        transaction.commit().map_err(db_error)?;
        Ok(Some(run))
    }

    /// Begin the next start attempt for a claimed Run: the next idempotency key.
    ///
    /// Only a fenced owner may do this, and only before a session is bound.
    pub fn next_run_start_attempt(
        &self,
        user_id: &str,
        run_id: &str,
        worker_id: &str,
        fence: i64,
        now_ms: i64,
    ) -> Result<Option<i64>, String> {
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
                "UPDATE runs SET start_attempt=start_attempt+1,updated_at_ms=?3
                 WHERE id=?1 AND user_id=?2 AND phase='preparing'",
                params![run_id, user_id, now_ms],
            )
            .map_err(db_error)?;
        let attempt = if changed == 1 {
            transaction
                .query_row(
                    "SELECT start_attempt FROM runs WHERE id=?1",
                    [run_id],
                    |row| row.get(0),
                )
                .map_err(db_error)?
        } else {
            None
        };
        transaction.commit().map_err(db_error)?;
        Ok(attempt)
    }
}
